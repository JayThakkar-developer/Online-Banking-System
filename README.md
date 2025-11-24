# Distributed Online Banking System

This project is a full-stack simulation of a distributed online banking system, created as a case study for a Distributed Computing lab. It demonstrates several core concepts of distributed systems using a Node.js/gRPC backend and a React frontend.

## Core Concepts Implemented

1.  **Client-Server Communication (gRPC)**: The frontend communicates with a load balancer via HTTP, which then uses gRPC to talk to the backend server replicas. The `protos/bank.proto` file defines the service contract.
2.  **Multithreading/Concurrency**: Node.js handles concurrent client requests through its non-blocking, asynchronous event loop model, allowing each replica to manage multiple operations simultaneously.
3.  **Clock Synchronization (Lamport Clocks)**: Each replica maintains a Lamport logical clock. The clock value is incremented for each local write event and is updated (`max(local_clock, received_clock) + 1`) when receiving a replicated write message. This provides a partial ordering of events across the system. You can see the clock timestamp in each replica's log file.
4.  **Leader Election (Bully Algorithm)**: Replicas use the Bully algorithm to elect a coordinator. If the current coordinator fails (detected via heartbeats), a replica with a lower ID will start an election. It sends messages to all replicas with higher IDs. If none respond, it declares itself the winner.
5.  **Data Consistency (Primary-Backup)**: The system uses a Primary-Backup model for strong consistency. All write operations (deposit, withdraw) are sent to the elected coordinator (Primary). The coordinator performs the operation and then replicates the new state to all backup replicas before confirming success. Read operations (get balance) can be handled by any replica to distribute the load.
6.  **Load Balancing (Round Robin)**: A simple load balancer (`load-balancer/index.js`) sits in front of the replicas. It distributes read requests (`GetBalance`) across all available replicas in a round-robin fashion. Write requests are intelligently forwarded to the current coordinator.

## Project Structure

```
/
├── backend/            # All backend services
│   ├── load-balancer/    # Node.js Express API Gateway
│   ├── protos/           # gRPC .proto file definition
│   └── replicas/         # Core replica logic, DBs, and logs
├── frontend/           # React user interface
├── package.json        # Root dependencies and scripts
└── README.md
```

## How to Run the Project

### Prerequisites

-   Node.js (v14 or later)
-   npm (usually comes with Node.js)

### Setup

1.  Clone the repository or create the files as described.
2.  Open a terminal in the project's root directory (`distributed-banking-system/`).
3.  Install all dependencies for the backend and frontend with a single command:
    ```bash
    npm run install:all
    ```

### Running the System

1.  From the root directory, start all backend replicas and the frontend with one command:
    ```bash
    npm start
    ```
2.  This command will concurrently:
    -   Start 3 replica servers on ports `50051`, `50052`, `50053`.
    -   Start the load balancer on port `4000`.
    -   Start the React development server on port `3000`.
3.  Open your web browser and navigate to **http://localhost:3000**.

## How to Test the Concepts

1.  **Observe Leader Election**: When you first run `npm start`, watch the terminal logs. You will see replicas starting an election, and one (Replica 3, the highest ID) will announce itself as the winner. The frontend will update to show a 👑 on the leader.

2.  **Test Primary-Backup & Load Balancing**:
    -   Click the "Refresh Balance" button multiple times. In the load balancer's terminal, you'll see it's forwarding requests to different replicas in a round-robin fashion (`Forwarding GetBalance to Replica 1`, `Forwarding GetBalance to Replica 2`, etc.).
    -   Perform a "Deposit" or "Withdraw". The request will always be handled by the coordinator (e.g., `Replica 3`). Check the logs for other replicas to see the "Replicated write" message.

3.  **Simulate a Coordinator Failure**:
    -   Identify the terminal window running the coordinator (e.g., Replica 3).
    -   Stop it by pressing `Ctrl + C` in that specific terminal pane.
    -   Watch the other replica logs. After a few seconds, they will detect the failure via failed heartbeats and start a new election.
    -   Replica 2 will win the election.
    -   The frontend UI will automatically update to show Replica 2 as the new leader. Write operations will now work again.

    ## Authentication (Added)

    - **Register page:** `http://localhost:3000/register.html` — create a new user (username + password).
    - **Login page:** `http://localhost:3000/login.html` — obtain a JWT token on successful login. The token is stored in `localStorage` under `db_token`.

    The backend exposes two new endpoints on the load balancer:
    - `POST /api/register` — body `{ username, password, name? }`.
    - `POST /api/login` — body `{ username, password }`.

    Note: After pulling these changes, install new dependencies from the project root:

    ```powershell
    npm install
    cd frontend; npm install
    ```

    Then start the project as before with `npm start`.