require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const cron = require('node-cron');
const connectDB = require('./config/db');
const Property = require('./models/Property.model');
const iCalSyncService = require('./services/iCalSyncService');

const authRoutes = require('./routes/authRoutes');
const propertyRoutes = require('./routes/propertyRoutes');
const policyRoutes = require('./routes/policyRoutes');
const claimRoutes = require('./routes/claimRoutes');
const adminRoutes = require('./routes/adminRoutes');

const app = express();
connectDB();

// Global Middleware
app.use(helmet());
app.use(cors({
  origin: [
    "http://localhost:3000",
    "https://stay-shield-frontend.vercel.app",
    process.env.CLIENT_URL
  ].filter(Boolean),
  credentials: true
}));
app.use(express.json());
app.use(morgan('dev'));

// Health Check
app.get('/health', (req, res) => {
  res.status(200).json({ success: true, status: 'OK', timestamp: new Date() });
});

// Mount API Routes
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/properties', propertyRoutes);
app.use('/api/v1/policies', policyRoutes);
app.use('/api/v1/claims', claimRoutes);
app.use('/api/v1/admin', adminRoutes);

// 404 Handler
app.use((req, res) => {
  res.status(404).json({ success: false, message: `Route ${req.originalUrl} not found` });
});

// Global Error Handler
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(err.statusCode || 500).json({
    success: false,
    message: err.message || 'Internal Server Error',
  });
});

// Background Cron: Sync all active calendars every 2 hours
cron.schedule('0 */2 * * *', async () => {
  console.log('[CRON] Starting 2-hour iCal sync job...');
  try {
    const activeProperties = await Property.find({ status: 'Active_Monitoring' }).select('_id');
    for (const prop of activeProperties) {
      await iCalSyncService.syncProperty(prop._id);
    }
    console.log(`[CRON] Synced ${activeProperties.length} properties.`);
  } catch (error) {
    console.error('[CRON] Sync error:', error.message);
  }
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`StayShield Backend running on port ${PORT}`);
});