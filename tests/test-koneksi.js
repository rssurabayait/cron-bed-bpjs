const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const crypto = require('crypto');
const axios = require('axios');
const logger = require('../src/utils/logger');

async function testConnection() {
  const baseUrl = process.env.BPJS_BASE_URL;
  // ... rest of the code
  const consId = process.env.BPJS_CONS_ID;
  const secretKey = process.env.BPJS_SECRET_KEY;
  const userKey = process.env.BPJS_USER_KEY;
  const ppk = process.env.BPJS_KODE_PPK;

  const timestamp = Math.floor(Date.now() / 1000);
  const dataSignature = consId + "&" + timestamp;
  const signature = crypto.createHmac('sha256', secretKey)
    .update(dataSignature)
    .digest('base64');

  const headers = {
    'X-cons-id': consId,
    'X-timestamp': timestamp,
    'X-signature': signature,
    'user_key': userKey,
    'Content-Type': 'application/json',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
  };

  const fullUrl = `${baseUrl}/aplicaresws/rest/bed/read/${ppk}/1/100`;

  try {
    const response = await axios.get(fullUrl, { headers });
    logger.info(`Response Status: ${response.status}`);
    logger.info(`Response Data: ${JSON.stringify(response.data)}`);
  } catch (error) {
    if (error.response) {
      if (error.response.status === 401) {
        logger.error('Unauthorized: Check your credentials (consId, secretKey, userKey)');
      }
      logger.error(`Error Status: ${error.response.status}`);
      logger.error(`Error Data: ${JSON.stringify(error.response.data)}`);
    } else {
      logger.error(`Error: ${error.message}`);
    }
  }
}

testConnection();