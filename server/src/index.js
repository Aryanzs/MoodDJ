// src/index.js
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');

const authRoutes = require('./routes/auth');
const recRoutes  = require('./routes/recs');
const playRoutes = require('./routes/play');
const testRoutes = require('./routes/test');



const app  = express();
const PORT = process.env.PORT ;

// Allow your Vite dev UI to talk to the API and send cookies
app.use(cors({
  origin: ['http://localhost:5173', 'http://127.0.0.1:5173'],
  credentials: true,
}));

// Parse JSON bodies and cookies
app.use(express.json());
app.use(cookieParser(process.env.COOKIE_SECRET));

// Quick sanity route
app.get('/health', (_, res) => res.json({ ok: true }));

// OAuth + API routes
app.use('/auth/spotify', authRoutes);
app.use('/api', recRoutes);
app.use('/api', playRoutes);
app.use('/api', testRoutes);




// Start server (binding to loopback for clarity)
app.listen(PORT, '127.0.0.1', () => {
  console.log(`Server listening on http://127.0.0.1:${PORT}`);
});
