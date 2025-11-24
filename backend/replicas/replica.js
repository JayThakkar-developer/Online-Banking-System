const grpc = require('@grpc/grpc-js');
const protoLoader = require('@grpc/proto-loader');
const fs = require('fs');
const path = require('path');

const PROTO_PATH = path.join(__dirname, '../protos/bank.proto');
const packageDefinition = protoLoader.loadSync(PROTO_PATH);
const bankProto = grpc.loadPackageDefinition(packageDefinition).bank;

// --- CONFIGURATION ---
const REPLICA_ID = parseInt(process.argv[2], 10);
const PORT = parseInt(process.argv[3], 10);
const PEERS = [
    { id: 1, port: 50051 },
    { id: 2, port: 50052 },
    { id: 3, port: 50053 },
];

const DB_PATH = path.join(__dirname, `db_configs/replica_${REPLICA_ID}_db.json`);
const LOG_PATH = path.join(__dirname, `logs/replica_${REPLICA_ID}.log`);

// --- STATE ---
let state = {
    lamportClock: 0,
    isCoordinator: false,
    coordinatorId: null,
    db: JSON.parse(fs.readFileSync(DB_PATH, 'utf8')),
    peers: {},
    electionInProgress: false
};

// --- HELPER FUNCTIONS ---
function log(message) {
    const timestamp = new Date().toISOString();
    const logMessage = `[Replica ${REPLICA_ID} | Clock: ${state.lamportClock} | Coord: ${state.coordinatorId}] ${timestamp}: ${message}\n`;
    fs.appendFileSync(LOG_PATH, logMessage);
    console.log(logMessage.trim());
}

function updateDb(accountId, newBalance) {
    state.db[accountId].balance = newBalance;
    fs.writeFileSync(DB_PATH, JSON.stringify(state.db, null, 2));
}

// --- CLOCK SYNCHRONIZATION ---
function tick() {
    state.lamportClock++;
}

function syncClock(receivedTimestamp) {
    state.lamportClock = Math.max(state.lamportClock, receivedTimestamp) + 1;
}

// --- PRIMARY-BACKUP REPLICATION ---
async function replicateWriteToPeers(accountId, newBalance, transactionLog) {
    tick();
    const promises = [];
    for (const peer of PEERS) {
        if (peer.id !== REPLICA_ID) {
            const request = {
                accountId,
                newBalance,
                lamportTimestamp: state.lamportClock,
                transactionLog
            };
            const promise = new Promise((resolve) => {
                state.peers[peer.id].internal.ReplicateWrite(request, (err, response) => {
                    if (err) {
                        log(`Failed to replicate to peer ${peer.id}: ${err.message}`);
                        resolve(false);
                    } else {
                        log(`Successfully replicated to peer ${peer.id}`);
                        resolve(true);
                    }
                });
            });
            promises.push(promise);
        }
    }
    await Promise.all(promises);
}

// --- BANKING SERVICE IMPLEMENTATION (for clients) ---
const bankingImpl = {
    getBalance: (call, callback) => {
        const { accountId } = call.request;
        const balance = state.db[accountId]?.balance;
        log(`Balance inquiry for ${accountId}`);
        callback(null, { balance, message: `Balance is ${balance}`, handledBy: `Replica ${REPLICA_ID}` });
    },

    deposit: async (call, callback) => {
        if (!state.isCoordinator) {
             return callback({ code: grpc.status.UNAVAILABLE, details: `Not the coordinator. Please contact Replica ${state.coordinatorId}.` });
        }
        tick();
        const { accountId, amount } = call.request;
        const newBalance = (state.db[accountId].balance || 0) + amount;
        const transactionLog = `DEPOSIT ${amount} to ${accountId} -> New Balance: ${newBalance}`;
        updateDb(accountId, newBalance);
        log(transactionLog);
        await replicateWriteToPeers(accountId, newBalance, transactionLog);
        callback(null, { success: true, newBalance, message: "Deposit successful", handledBy: `Replica ${REPLICA_ID}` });
    },

    withdraw: async (call, callback) => {
        if (!state.isCoordinator) {
            return callback({ code: grpc.status.UNAVAILABLE, details: `Not the coordinator. Please contact Replica ${state.coordinatorId}.` });
        }
        tick();
        const { accountId, amount } = call.request;
        if (state.db[accountId].balance < amount) {
            return callback(null, { success: false, newBalance: state.db[accountId].balance, message: "Insufficient funds", handledBy: `Replica ${REPLICA_ID}` });
        }
        const newBalance = state.db[accountId].balance - amount;
        const transactionLog = `WITHDRAW ${amount} from ${accountId} -> New Balance: ${newBalance}`;
        updateDb(accountId, newBalance);
        log(transactionLog);
        await replicateWriteToPeers(accountId, newBalance, transactionLog);
        callback(null, { success: true, newBalance, message: "Withdrawal successful", handledBy: `Replica ${REPLICA_ID}` });
    },
};

// --- INTERNAL SERVICE IMPLEMENTATION (for replicas) ---
const internalImpl = {
    replicateWrite: (call, callback) => {
        const { accountId, newBalance, lamportTimestamp, transactionLog } = call.request;
        syncClock(lamportTimestamp);
        updateDb(accountId, newBalance);
        log(`Replicated write: ${transactionLog}`);
        callback(null, { success: true });
    },

    startElection: (call, callback) => {
        const { candidateId } = call.request;
        log(`Received election message from ${candidateId}`);
        if (REPLICA_ID > candidateId) {
            callback(null, { accepted: true }); // Acknowledge and will start my own election
            startElection();
        } else {
            callback(null, { accepted: false }); // Acknowledge but won't start election
        }
    },
    
    announceVictory: (call, callback) => {
        const { coordinatorId } = call.request;
        log(`Received victory message. New coordinator is ${coordinatorId}`);
        state.coordinatorId = coordinatorId;
        state.isCoordinator = (REPLICA_ID === coordinatorId);
        state.electionInProgress = false;
        callback(null, { received: true });
    },

    heartbeat: (call, callback) => {
        callback(null, { alive: true });
    }
};

// --- BULLY ELECTION ALGORITHM ---
async function startElection() {
    if (state.electionInProgress) return;
    state.electionInProgress = true;
    log("Starting an election...");

    const higherPeers = PEERS.filter(p => p.id > REPLICA_ID);
    if (higherPeers.length === 0) {
        // I am the highest ID, I win.
        announceVictoryToPeers();
        return;
    }

    let gotResponse = false;
    const electionPromises = higherPeers.map(peer => {
        return new Promise(resolve => {
            state.peers[peer.id].internal.StartElection({ candidateId: REPLICA_ID }, { deadline: new Date().getTime() + 1000 }, (err, response) => {
                if (!err) {
                    gotResponse = true;
                }
                resolve();
            });
        });
    });

    await Promise.all(electionPromises);

    if (!gotResponse) {
        // No one with a higher ID responded, I win.
        announceVictoryToPeers();
    } else {
        log("A higher ID peer responded. Backing down.");
        // Set a timeout to check if a victory message arrives
        setTimeout(() => {
            if (state.electionInProgress) { // If no victory message came
                log("No victory message received. Starting another election.");
                startElection();
            }
        }, 3000);
    }
}

function announceVictoryToPeers() {
    log("I won the election. Announcing victory.");
    state.isCoordinator = true;
    state.coordinatorId = REPLICA_ID;
    state.electionInProgress = false;

    PEERS.forEach(peer => {
        if (peer.id !== REPLICA_ID && state.peers[peer.id]) {
            state.peers[peer.id].internal.AnnounceVictory({ coordinatorId: REPLICA_ID }, (err, res) => {
                if (err) log(`Failed to announce victory to ${peer.id}: ${err.message}`);
            });
        }
    });
}


// --- FAILURE DETECTION ---
function checkCoordinatorHealth() {
    if (state.isCoordinator || state.coordinatorId === null) return;
    
    const coordClient = state.peers[state.coordinatorId]?.internal;
    if (!coordClient) {
        log(`Coordinator ${state.coordinatorId} is missing. Starting election.`);
        startElection();
        return;
    }

    coordClient.Heartbeat({ replicaId: REPLICA_ID }, { deadline: new Date().getTime() + 500 }, (err, response) => {
        if (err) {
            log(`Coordinator ${state.coordinatorId} seems down (${err.details}). Starting election.`);
            startElection();
        } else {
            // log(`Coordinator ${state.coordinatorId} is alive.`);
        }
    });
}


// --- MAIN SERVER LOGIC ---
function main() {
    // Clear log file on start
    fs.writeFileSync(LOG_PATH, '');

    const server = new grpc.Server();
    server.addService(bankProto.Banking.service, bankingImpl);
    server.addService(bankProto.Internal.service, internalImpl);

    server.bindAsync(`0.0.0.0:${PORT}`, grpc.ServerCredentials.createInsecure(), (err, port) => {
        if (err) {
            console.error(err);
            return;
        }
        log(`Server running at http://0.0.0.0:${port}`);
        server.start();

        // Connect to all peers
        PEERS.forEach(peer => {
            if (peer.id !== REPLICA_ID) {
                const client = new bankProto.Internal(`localhost:${peer.port}`, grpc.credentials.createInsecure());
                state.peers[peer.id] = { internal: client };
            }
        });

        // Initial election and periodic health checks
        setTimeout(startElection, 2000);
        setInterval(checkCoordinatorHealth, 5000);
    });
}

main();