const axios = require('axios');
const config = require('../config');
const logger = require('./logger');

// Kirim satu pesan ke satu chat. Coba Markdown dulu; jika gagal karena
// parse_mode (mis. karakter khusus pada teks error), fallback ke plain text.
const postMessage = async (url, id, text) => {
  try {
    return await axios.post(url, { chat_id: id, text, parse_mode: 'Markdown' }, { timeout: 20000 });
  } catch (err) {
    const desc = err.response && err.response.data && err.response.data.description;
    const isParseError = typeof desc === 'string' && /parse|entit/i.test(desc);
    if (isParseError) {
      logger.warn(`Telegram Markdown ditolak (${desc}); mengirim ulang sebagai plain text`);
      return await axios.post(url, { chat_id: id, text, disable_web_page_preview: true }, { timeout: 20000 });
    }
    throw err;
  }
};

const sendTelegram = async (message) => {
  const { botToken, chatId } = config.telegram || {};
  if (!botToken || !chatId) {
    logger.info('Telegram not configured, skipping notification');
    return { ok: false, reason: 'not-configured' };
  }

  const url = `https://api.telegram.org/bot${botToken}/sendMessage`;

  const now = new Date().toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });

  let headerIcon = '??';
  let title = 'INFORMASI SISTEM';

  if (message.includes('?')) {
    headerIcon = '??';
    title = 'SINKRONISASI BERHASIL';
  } else if (message.includes('??')) {
    headerIcon = '??';
    title = 'PERINGATAN SISTEM';
  } else if (message.includes('??') || message.includes('?') || message.includes('Error')) {
    headerIcon = '??';
    title = 'SINKRONISASI GAGAL';
  }

  const text = `
${headerIcon} *${title}*
?? *${config.app.namaPpk}*
??????????????????????????
${message}
??????????????????????????
?? ${now}
  `.trim();

  const chatIds = chatId.split(',').map(id => id.trim()).filter(id => id);

  const sendWithRetry = async (id, attempts = 3) => {
    let lastDesc = '';
    for (let i = 1; i <= attempts; i++) {
      try {
        await postMessage(url, id, text);
        return { id, ok: true };
      } catch (err) {
        lastDesc = (err.response && err.response.data && err.response.data.description) || err.message || err.code;
        logger.error(`Telegram Error for ID ${id} (attempt ${i}/${attempts}): ${lastDesc}`);
        // "chat not found" / 403 tidak akan pulih dengan retry -> hentikan cepat
        const permanent = /chat not found|bot was blocked|not enough rights|chat_id is empty|Forbidden/i.test(String(lastDesc));
        if (permanent) break;
        if (i < attempts) await new Promise(r => setTimeout(r, 3000 * i));
      }
    }
    return { id, ok: false, error: lastDesc };
  };

  const results = [];
  for (const id of chatIds) {
    results.push(await sendWithRetry(id));
  }

  const failed = results.filter(r => !r.ok);
  if (failed.length) {
    logger.error(`Telegram: ${failed.length}/${results.length} chat gagal: ${failed.map(f => `${f.id} (${f.error})`).join('; ')}`);
  } else {
    logger.info(`Telegram: notifikasi terkirim ke ${results.length} chat`);
  }

  return { ok: failed.length === 0, results };
};

module.exports = { sendTelegram };
