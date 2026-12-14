require('dotenv').config();
const axios = require('axios');

const token = process.env.TELEGRAM_BOT_TOKEN;

if (!token || token === 'your_telegram_bot_token') {
    console.error('❌  Error: TELEGRAM_BOT_TOKEN belum diset di file .env');
    process.exit(1);
}

const url = `https://api.telegram.org/bot${token}/getUpdates`;

console.log(`🔍  Mengecek update untuk token: ${token.substring(0, 10)}...`);

axios.get(url)
    .then(response => {
        const data = response.data;
        if (data.ok && data.result.length > 0) {
            console.log('✅  Ditemukan pesan!');
            data.result.forEach(update => {
                if (update.message) {
                    const chat = update.message.chat;
                    console.log(`--------------------------------------------------`);
                    console.log(`👤  Pengirim: ${chat.first_name} ${chat.last_name || ''} (@${chat.username})`);
                    console.log(`🆔  CHAT ID: ${chat.id}`);
                    console.log(`💬  Pesan: ${update.message.text}`);
                    console.log(`--------------------------------------------------`);
                }
            });
            console.log('\n👉  Salin CHAT ID di atas ke file .env (TELEGRAM_CHAT_ID)');
        } else {
            console.log('⚠️  Tidak ada pesan baru.');
            console.log('👉  Silakan kirim pesan "halo" atau klik /start ke bot Anda di Telegram, lalu jalankan script ini lagi.');
        }
    })
    .catch(error => {
        console.error('❌  Gagal mengambil update:', error.message);
    });
