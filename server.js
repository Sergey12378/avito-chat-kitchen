require('dotenv').config();
const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const cors = require('cors');
const axios = require('axios');
const crypto = require('crypto');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const clients = new Set();
let avitoToken = null;
let avitoAccountId = process.env.AVITO_ACCOUNT_ID || '150615657';
let tokenExpiresAt = null;

// ==================== WEBSOCKET ====================
wss.on('connection', (ws) => {
  clients.add(ws);
  console.log(`✅ Клиент подключён. Всего: ${clients.size}`);
  ws.on('close', () => { clients.delete(ws); });
  ws.on('error', (err) => console.error('WS error:', err));
});

function broadcast(data) {
  const msg = JSON.stringify(data);
  clients.forEach(c => { if (c.readyState === WebSocket.OPEN) c.send(msg); });
}

// ==================== AVITO TOKEN ====================
async function getAvitoToken(force = false) {
  if (avitoToken && !force && tokenExpiresAt && Date.now() < tokenExpiresAt) {
    return avitoToken;
  }
  try {
    const params = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: process.env.AVITO_CLIENT_ID,
      client_secret: process.env.AVITO_CLIENT_SECRET
    });
    const res = await axios.post('https://api.avito.ru/token', params, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
    });
    avitoToken = res.data.access_token;
    tokenExpiresAt = Date.now() + (res.data.expires_in - 300) * 1000;
    console.log('✅ Токен Avito получен');
    return avitoToken;
  } catch (e) {
    console.error('❌ Ошибка токена:', e.response?.data || e.message);
    throw e;
  }
}

// ==================== WEBHOOK Avito ====================
app.get('/webhook/avito', (req, res) => {
  const challenge = req.query.challenge;
  console.log('🔄 Верификация:', challenge);
  res.send(challenge || 'OK');
});

app.post('/webhook/avito', async (req, res) => {
  try {
    const sig = req.headers['x-avito-request-signature'];
    if (sig && process.env.AVITO_CLIENT_SECRET) {
      const hmac = crypto.createHmac('sha256', process.env.AVITO_CLIENT_SECRET);
      hmac.update(JSON.stringify(req.body));
      if (sig !== hmac.digest('hex')) {
        console.warn('⚠️ Неверная подпись');
      }
    }

    const data = req.body;
    console.log('📩 Событие:', JSON.stringify(data).slice(0, 150));

    if (data.type === 'message_new' || (data.message && data.message.text)) {
      const msg = {
        platform: 'avito',
        clientName: data.sender_name || data.client?.name || 'Клиент',
        text: data.message?.text || data.text || '',
        adTitle: data.ad?.title || '',
        timestamp: Date.now()
      };
      console.log(`💬 ${msg.clientName}: ${msg.text.slice(0, 50)}`);
      broadcast({ type: 'new_message', payload: msg });
    }
    res.status(200).send('OK');
  } catch (e) {
    console.error('❌ Ошибка вебхука:', e);
    res.status(500).send('Error');
  }
});

// ==================== ОТПРАВКА СООБЩЕНИЙ ====================
app.post('/api/send-message', async (req, res) => {
  try {
    const { chatId, text } = req.body;
    if (!chatId || !text) return res.status(400).json({ error: 'chatId и text обязательны' });
    
    const token = await getAvitoToken();
    const url = `https://api.avito.ru/messaging/v1/accounts/${avitoAccountId}/chats/${chatId}/messages`;
    
    const response = await axios.post(url, { text }, {
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' }
    });
    
    console.log('✅ Сообщение отправлено');
    res.json({ success: true, messageId: response.data.id });
  } catch (e) {
    console.error('❌ Ошибка отправки:', e.response?.data || e.message);
    res.status(500).json({ error: 'Failed', details: e.response?.data || e.message });
  }
});

// ==================== HEALTH CHECK ====================
app.get('/health', (req, res) => {
  res.json({
    status: 'online',
    clients: clients.size,
    avito: avitoToken ? 'connected' : 'disconnected',
    account: avitoAccountId
  });
});

// ==================== ЗАПУСК ====================
const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', async () => {
  console.log('🚀 Сервер запущен на порту', PORT);
  try { await getAvitoToken(); } catch(e) { console.warn('⚠️ Токен не получен'); }
});

process.on('unhandledRejection', (r, p) => console.error('Unhandled:', r));
process.on('uncaughtException', (e) => console.error('Uncaught:', e));