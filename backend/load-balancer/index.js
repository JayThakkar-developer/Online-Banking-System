const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const grpc = require('@grpc/grpc-js');
const protoLoader = require('@grpc/proto-loader');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');

const app = express();
app.use(cors());
app.use(bodyParser.json());

const PROTO_PATH = path.join(__dirname, '../protos/bank.proto');
const packageDefinition = protoLoader.loadSync(PROTO_PATH);
const bankProto = grpc.loadPackageDefinition(packageDefinition).bank;

const REPLICAS = [
    { id: 1, port: 50051, client: null, coordinator: false },
    { id: 2, port: 50052, client: null, coordinator: false },
    { id: 3, port: 50053, client: null, coordinator: false }
];

let coordinatorId = null;

// Initialize gRPC clients for all replicas
REPLICAS.forEach(replica => {
    replica.client = new bankProto.Banking(`localhost:${replica.port}`, grpc.credentials.createInsecure());
});

let nextReplicaIndex = 0;

// --- Load Balancer Logic ---
function getNextReplica() {
    const replica = REPLICAS[nextReplicaIndex];
    nextReplicaIndex = (nextReplicaIndex + 1) % REPLICAS.length;
    return replica;
}

// --- API Endpoints ---
app.post('/api/balance', (req, res) => {
    const replica = getNextReplica(); // Round-robin for read operations
    console.log(`Forwarding GetBalance to Replica ${replica.id}`);
    replica.client.GetBalance({ accountId: req.body.accountId }, (err, response) => {
        if (err) return res.status(500).send(err);
        res.json(response);
    });
});

function handleWriteOperation(operation, req, res) {
    if (!coordinatorId) {
        return res.status(503).json({ message: "No coordinator available to process write operations." });
    }
    const coordinatorReplica = REPLICAS.find(r => r.id === coordinatorId);
    if (!coordinatorReplica) {
        return res.status(503).json({ message: `Coordinator (ID: ${coordinatorId}) not found.` });
    }
    
    console.log(`Forwarding ${operation} to Coordinator Replica ${coordinatorId}`);
    coordinatorReplica.client[operation](req.body, (err, response) => {
        if (err) {
            // If the coordinator is unavailable, it may have failed. Trigger re-check.
            if (err.code === grpc.status.UNAVAILABLE) {
                console.log(`Coordinator ${coordinatorId} unavailable. A new election should occur.`);
                coordinatorId = null; // Clear coordinator to force re-check
            }
            return res.status(500).json({ message: err.details });
        }
        res.json(response);
    });
}

// --- JWT AUTH MIDDLEWARE ---
function authMiddleware(req, res, next) {
    const authHeader = req.headers['authorization'] || req.headers['Authorization'];
    if (!authHeader || !authHeader.startsWith('Bearer ')) return res.status(401).json({ message: 'Missing or invalid Authorization header' });
    const token = authHeader.slice(7);
    try {
        const payload = jwt.verify(token, JWT_SECRET);
        req.user = payload;
        next();
    } catch (err) {
        return res.status(401).json({ message: 'Invalid or expired token' });
    }
}

// Protect write operations
app.post('/api/deposit', authMiddleware, (req, res) => handleWriteOperation('Deposit', req, res));
app.post('/api/withdraw', authMiddleware, (req, res) => handleWriteOperation('Withdraw', req, res));

// --- Status Endpoint for Frontend ---
app.get('/api/status', async (req, res) => {
    // We infer the coordinator by reading logs. A more robust system would have a direct query.
    try {
        const logData1 = fs.readFileSync(path.join(__dirname, `../replicas/logs/replica_1.log`), 'utf8').split('\n');
        const lastCoordLine = logData1.reverse().find(line => line.includes('New coordinator is') || line.includes('I won the election'));
        if (lastCoordLine) {
            const match = lastCoordLine.match(/New coordinator is (\d+)/);
            if (match) {
                coordinatorId = parseInt(match[1], 10);
            } else if (lastCoordLine.includes('I won the election')) {
                const selfMatch = lastCoordLine.match(/\[Replica (\d+)/);
                if(selfMatch) coordinatorId = parseInt(selfMatch[1], 10);
            }
        }
    } catch (e) { /* ignore if log file not found */ }

    res.json({
        replicas: REPLICAS.map(r => ({ id: r.id, port: r.port })),
        coordinatorId: coordinatorId
    });
});

const PORT = 4000;

// --- AUTH CONFIG ---
const USERS_PATH = path.join(__dirname, '../users.json');
const JWT_SECRET = process.env.JWT_SECRET || 'distributed_banking_secret';

function loadUsers() {
    try {
        return JSON.parse(fs.readFileSync(USERS_PATH, 'utf8')) || {};
    } catch (e) {
        return {};
    }
}

function saveUsers(users) {
    fs.writeFileSync(USERS_PATH, JSON.stringify(users, null, 2));
}

// --- AUTH ENDPOINTS ---
app.post('/api/register', async (req, res) => {
    const { username, password, name } = req.body || {};
    if (!username || !password) return res.status(400).json({ message: 'username and password required' });

    const users = loadUsers();
    if (users[username]) return res.status(409).json({ message: 'Username already exists' });

    try {
        const hashed = await bcrypt.hash(password, 10);
        const id = Object.keys(users).length + 1;
        users[username] = { id, username, name: name || '', password: hashed };
        saveUsers(users);
        return res.json({ success: true, message: 'Registered successfully', user: { id, username, name: name || '' } });
    } catch (err) {
        return res.status(500).json({ message: 'Error registering user' });
    }
});

app.post('/api/login', async (req, res) => {
    const { username, password } = req.body || {};
    if (!username || !password) return res.status(400).json({ message: 'username and password required' });

    const users = loadUsers();
    const user = users[username];
    if (!user) return res.status(401).json({ message: 'Invalid credentials' });

    try {
        const ok = await bcrypt.compare(password, user.password);
        if (!ok) return res.status(401).json({ message: 'Invalid credentials' });
        const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: '6h' });
        return res.json({ success: true, token, user: { id: user.id, username: user.username, name: user.name } });
    } catch (err) {
        return res.status(500).json({ message: 'Error during login' });
    }
});
app.listen(PORT, () => {
    console.log(`Load Balancer running on http://localhost:${PORT}`);
});