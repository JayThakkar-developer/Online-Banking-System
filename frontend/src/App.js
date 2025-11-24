import React, { useState, useEffect } from 'react';
import './App.css';

function App() {
  const [accountId, setAccountId] = useState('user123');
  const [amount, setAmount] = useState(100);
  const [balance, setBalance] = useState(null);
  const [message, setMessage] = useState('');
  const [lastHandledBy, setLastHandledBy] = useState('');
  const [systemStatus, setSystemStatus] = useState({ replicas: [], coordinatorId: null });

  const fetchStatus = async () => {
    try {
      const response = await fetch('/api/status');
      const data = await response.json();
      setSystemStatus(data);
    } catch (error) {
      console.error('Failed to fetch system status:', error);
    }
  };
  
  const getBalance = async () => {
    try {
      const response = await fetch('/api/balance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId }),
      });
      const data = await response.json();
      setBalance(data.balance);
      setMessage(data.message);
      setLastHandledBy(data.handledBy);
    } catch (error) {
      setMessage('Error fetching balance.');
    }
  };

  const deposit = async () => {
    try {
      const token = localStorage.getItem('db_token');
      const response = await fetch('/api/deposit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({ accountId, amount: parseFloat(amount) }),
      });
      const data = await response.json();
       if(response.ok) {
        setBalance(data.newBalance);
        setMessage(`Deposit successful! New balance: ${data.newBalance}`);
        setLastHandledBy(data.handledBy);
      } else {
        setMessage(`Error: ${data.message}`);
      }
    } catch (error) {
       setMessage('Error during deposit.');
    }
  };

  const withdraw = async () => {
    try {
      const token = localStorage.getItem('db_token');
      const response = await fetch('/api/withdraw', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({ accountId, amount: parseFloat(amount) }),
      });
      const data = await response.json();
      if(response.ok && data.success) {
        setBalance(data.newBalance);
        setMessage(`Withdrawal successful! New balance: ${data.newBalance}`);
        setLastHandledBy(data.handledBy);
      } else {
        setMessage(`Error: ${data.message}`);
      }
    } catch (error) {
      setMessage('Error during withdrawal.');
    }
  };
  
  useEffect(() => {
    // Require authentication: redirect to login page if no token
    const token = localStorage.getItem('db_token');
    if (!token) {
      window.location.href = '/login.html';
      return;
    }

    fetchStatus(); // Initial fetch
    getBalance(); // Initial balance
    const interval = setInterval(fetchStatus, 2000); // Poll for status every 2 seconds
    return () => clearInterval(interval);
  }, []);

  return (
    <div className="App">
      <header className="App-header">
        <h1>Distributed Banking System 🏦</h1>
        <div style={{ position: 'absolute', right: 24, top: 18 }}>
          <a href="/login.html" style={{ marginRight: 12, color: '#fff', textDecoration: 'underline' }}>Login</a>
          <a href="/register.html" style={{ color: '#fff', textDecoration: 'underline' }}>Register</a>
        </div>
      </header>
      <main>
        <div className="system-status">
          <h2>System Status</h2>
          <div className="replicas">
            {systemStatus.replicas.map(replica => (
              <div
                key={replica.id}
                className={`replica-node ${replica.id === systemStatus.coordinatorId ? 'coordinator' : ''}`}
              >
                Replica {replica.id}
                {replica.id === systemStatus.coordinatorId && <span className="leader-badge">👑 Leader</span>}
              </div>
            ))}
          </div>
           {lastHandledBy && <p className="handler-info">Last request handled by: <strong>{lastHandledBy}</strong></p>}
        </div>

        <div className="banking-card">
          <h2>Account: {accountId}</h2>
          <div className="balance-display">
            Current Balance: <span>${balance !== null ? balance.toFixed(2) : 'Loading...'}</span>
          </div>
          <div className="controls">
            <input
              type="number"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="Amount"
            />
            <button onClick={deposit}>Deposit</button>
            <button onClick={withdraw}>Withdraw</button>
            <button onClick={getBalance}>Refresh Balance</button>
          </div>
          {message && <p className={`message ${message.includes('Error') ? 'error' : ''}`}>{message}</p>}
        </div>
      </main>
    </div>
  );
}

export default App;