require('dotenv').config();
const createApp = require('./app');
const connectDB = require('./config/db');

const app = createApp();
const PORT = process.env.PORT || 3000;

connectDB().then(() => {
  app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
});
