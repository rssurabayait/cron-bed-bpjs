const axios = require('axios');
const http = require('http');
const https = require('https');
const config = require('../config');
const { generateHeaders } = require('../utils/crypto');

const BASE_URL = `${config.bpjs.baseUrl}/aplicaresws/rest/bed`;
const PPK = config.bpjs.kodePpk;

// Keep-alive: pakai ulang koneksi TCP/TLS (lebih cepat + tahan flapping)
const httpAgent = new http.Agent({ keepAlive: true });
const httpsAgent = new https.Agent({ keepAlive: true });

// Axios config with timeout (default validateStatus: hanya 2xx = sukses)
const getAxiosConfig = () => ({
  headers: generateHeaders(),
  timeout: 30000,
  httpAgent,
  httpsAgent
});

// Retry untuk operasi idempotent (GET). JANGAN dipakai untuk create/update.
const withRetry = async (fn, attempts = 3, label = '', isPermanent = () => false) => {
  let lastError;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      console.error(`⚠️  ${label} attempt ${i}/${attempts} failed: ${error.message}`);
      if (isPermanent(error)) {
        console.error(`   -> error permanen (HTTP ${error.response.status}), retry dihentikan.`);
        break;
      }
      if (i < attempts) await new Promise(r => setTimeout(r, 2000 * i));
    }
  }
  throw lastError;
};

const readBeds = async () => {
  try {
    const url = `${BASE_URL}/read/${PPK}/1/100`;
    console.log(`\n🔍 Requesting BPJS API: ${url}`);
    console.log(`⏱️  Timeout: 30 seconds`);

    // 401/403 dari BPJS hampir selalu PERMANEN (IP belum di-whitelist, WAF/F5
    // menolak, atau kredensial dicabut) -> jangan retry 3x karena sia-sia.
    const isPermanent = (e) => e && e.response && [401, 403].includes(e.response.status);

    const response = await withRetry(async () => {
      const axiosConfig = getAxiosConfig();
      return axios.get(url, axiosConfig);
    }, 3, 'BPJS read', isPermanent);
    console.log(`✅ BPJS Response Status: ${response.status}`);

    const list = response.data && response.data.response && response.data.response.list;
    if (Array.isArray(list)) {
      if (list.length === 0) {
        console.log(`⚠️  BPJS mengembalikan daftar KOSONG (0 bed).`);
      } else {
        console.log(`✅ Found ${list.length} beds from BPJS`);
      }
      return list;
    }

    // BPJS memakai bentuk khusus saat memang TIDAK ADA DATA:
    //   {"metadata":{"message":"Tidak ada data.","code":0,"totalitems":0}}
    // Ini kondisi SAH (bukan error) -> kembalikan array kosong.
    const meta = response.data && response.data.metadata;
    const noData = meta && Number(meta.totalitems) === 0 &&
      /tidak ada data/i.test(String(meta.message || ''));
    if (noData) {
      console.log(`ℹ️  BPJS: tidak ada data (totalitems=0).`);
      return [];
    }

    // Struktur benar-benar tidak dikenali. JANGAN anggap "0 bed" --
    // pemanggil bisa menghapus seluruh data di BPJS.
    throw new Error('BPJS response format tidak dikenali: ' +
      JSON.stringify(response.data).slice(0, 200));
  } catch (error) {
    console.error('\n❌ BPJS API Read Error:', error.message);
    if (error.code) {
      console.error('Error Code:', error.code);
    }
    if (error.response) {
      console.error('Response Status:', error.response.status);
      console.error('Response Data:', JSON.stringify(error.response.data));
      if (error.response.status === 403) {
        console.error('   403 Forbidden: permintaan DITOLAK di sisi server BPJS, bukan bug aplikasi.');
        console.error('   Cek: (1) IP publik server sudah di-whitelist BPJS?');
        console.error('        (2) Consumer ID / Secret Key / User Key masih aktif di portal Aplicares?');
        console.error('        (3) Endpoint new-api.bpjs-kesehatan.go.id masih benar?');
      }
    } else if (error.request) {
      console.error('⚠️  No response received from server (timeout or network issue)');
    }
    // Gagal read = abort sync, JANGAN return [] (memicu full reset destruktif)
    throw new Error('BPJS read failed: ' + error.message);
  }
};

const createBed = async (bedData) => {
  const url = `${BASE_URL}/create/${PPK}`;
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await axios.post(url, bedData, getAxiosConfig());
      process.stdout.write('.');
      return;
    } catch (error) {
      lastError = error;
      const isConnReset = error.code === 'ECONNRESET' || (error.message && error.message.includes('ECONNRESET'));
      if (isConnReset && attempt < 3) {
        await new Promise(r => setTimeout(r, 800 * attempt));
        continue;
      }
      break;
    }
  }
  console.error(`\nError Create ${bedData.koderuang}:`, lastError.message);
  throw lastError;
};

const updateBed = async (bedData) => {
  const url = `${BASE_URL}/update/${PPK}`;
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await axios.post(url, bedData, getAxiosConfig());
      process.stdout.write('.');
      return;
    } catch (error) {
      lastError = error;
      const isConnReset = error.code === 'ECONNRESET' || (error.message && error.message.includes('ECONNRESET'));
      if (isConnReset && attempt < 3) {
        await new Promise(r => setTimeout(r, 800 * attempt));
        continue;
      }
      break;
    }
  }
  console.error(`\nError Update ${bedData.koderuang}:`, lastError.message);
  throw lastError;
};

const deleteBed = async (kodeKelas, kodeRuang) => {
  const url = `${BASE_URL}/delete/${PPK}`;
  const payload = { kodekelas: kodeKelas, koderuang: kodeRuang };
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await axios.post(url, payload, getAxiosConfig());
      process.stdout.write('.');
      return;
    } catch (error) {
      lastError = error;
      const isConnReset = error.code === 'ECONNRESET' || (error.message && error.message.includes('ECONNRESET'));
      if (isConnReset && attempt < 3) {
        await new Promise(r => setTimeout(r, 800 * attempt));
        continue;
      }
      break;
    }
  }
  console.error(`\nError Delete ${kodeRuang}:`, lastError.message);
  throw lastError;
};

const deleteAllBeds = async () => {
  const currentBeds = await readBeds();
  console.log(`Deleting ${currentBeds.length} records...`);

  // Parallel delete dengan batch terukur
  await processBatch(currentBeds, async (bed) => {
    await deleteBed(bed.kodekelas, bed.koderuang);
  }, 3, 500);
};

// Helper: Process data in parallel with concurrency limit and delay
const processBatch = async (items, processFn, concurrency = 3, delayMs = 400) => {
  const results = { success: 0, failed: 0 };

  for (let i = 0; i < items.length; i += concurrency) {
    const batch = items.slice(i, i + concurrency);
    const promises = batch.map(item =>
      processFn(item)
        .then(() => { results.success++; })
        .catch(() => { results.failed++; })
    );
    await Promise.allSettled(promises);

    const progress = Math.min(i + concurrency, items.length);
    process.stdout.write(`\r[${progress}/${items.length}] `);
    if (delayMs > 0 && i + concurrency < items.length) {
      await new Promise(r => setTimeout(r, delayMs));
    }
  }

  console.log(`\n✅ Success: ${results.success} | ❌ Failed: ${results.failed}`);
  return results;
};

module.exports = { readBeds, createBed, updateBed, deleteBed, deleteAllBeds, processBatch };