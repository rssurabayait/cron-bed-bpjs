const axios = require('axios');
const http = require('http');
const https = require('https');
const config = require('../config');

const BASE_URL = config.sirs.baseUrl;
const RS_ID = config.sirs.rsId;
const PASSWORD = config.sirs.password;

// Keep-alive: pakai ulang koneksi TCP/TLS (lebih cepat + tahan flapping)
const httpAgent = new http.Agent({ keepAlive: true });
const httpsAgent = new https.Agent({ keepAlive: true });

// ponytail: SIRS pakai kode_tt numerik, bukan kodekelas lokal (VVP/VIP/KL1..)
const KELAS_TO_TT = { VVP: '1', VIP: '2', KL1: '3', KL2: '4', KL3: '5', ISO: '12' };

const mapToIdTt = (bed) => {
  const kode = String(bed.kodekelas || '').trim().toUpperCase();
  if (KELAS_TO_TT[kode]) return KELAS_TO_TT[kode];
  const n = (bed.namaruang || '').toUpperCase();
  if (n.includes('ICVCU') || n.includes('ICCU')) return '51';
  if (n.includes('NICU')) return '39';
  if (n.includes('PICU')) return '40';
  if (n.includes('RICU')) return '50';
  if (n.includes('HCU')) return '7';
  if (n.includes('PERINA')) return '14';
  if (n.includes('ISOLASI') || n === 'RIRA') return '12';
  if (n.includes('ICU')) return '38';
  if (n.includes('IGD')) return '37';
  if (n.includes('BERSALIN')) return '36';
  return '5'; // ponytail: fallback Kelas III, sesuaikan bila SIRS menolak
};

// SIRS selalu HTTP 200 bahkan saat gagal ("tidak ditemukan" di body) -> cek isi
const assertSirsOk = (data, label) => {
  const items = data && (data.fasyankes || data.data);
  const r = Array.isArray(items) ? items[0] : items;
  const msg = (r && r.message) || '';
  if (r && (r.sisrute?.ok === false || /tidak ditemukan|gagal|error|fail/i.test(msg))) {
    throw new Error(`SIRS rejected ${label}: ${msg}`);
  }
};
const generateSirsHeaders = () => {
  const timestamp = Math.floor(Date.now() / 1000);

  return {
    'x-rs-id': RS_ID,
    'x-Timestamp': timestamp,
    'x-pass': PASSWORD,
    'Content-Type': 'application/json'
  };
};

// timeoutMs: 30s untuk read, 60s untuk write (server SIRS lambat)
const getAxiosConfig = (timeoutMs = 30000) => ({
  headers: generateSirsHeaders(),
  timeout: timeoutMs,
  httpAgent,
  httpsAgent
});

// Retry untuk operasi idempotent (GET). JANGAN dipakai untuk create/update.
const withRetry = async (fn, attempts = 3, label = '') => {
  let lastError;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      console.error(`⚠️  ${label} attempt ${i}/${attempts} failed: ${error.message}`);
      if (i < attempts) await new Promise(r => setTimeout(r, 2000 * i));
    }
  }
  throw lastError;
};

const getBedReference = async () => {
  try {
    const url = `${BASE_URL}/Referensi/tempat_tidur`;
    console.log(`\n🔍 Fetching SIRS bed reference: ${url}`);
    
    const response = await axios.get(url, getAxiosConfig());
    console.log(`✅ SIRS Reference Response Status: ${response.status}`);
    
    if (response.data && response.data.tempat_tidur) {
      console.log(`✅ Found ${response.data.tempat_tidur.length} bed types from SIRS`);
      return response.data.tempat_tidur;
    }
    console.log(`⚠️  Empty reference from SIRS`);
    return [];
  } catch (error) {
    console.error('\n❌ SIRS Reference Error:', error.message);
    if (error.response) {
      console.error('Response Status:', error.response.status);
      console.error('Response Data:', JSON.stringify(error.response.data));
    }
    return [];
  }
};

const getRemoteBeds = async () => {
  try {
    const url = `${BASE_URL}/Fasyankes`;
    console.log(`\n🔍 Fetching SIRS beds: ${url}`);
    
    const response = await withRetry(
      () => axios.get(url, getAxiosConfig()),
      3,
      'SIRS read'
    );
    console.log(`✅ SIRS Response Status: ${response.status}`);

    const list = response.data?.fasyankes || response.data;
    if (Array.isArray(list)) {
      console.log(`✅ Found ${list.length} beds from SIRS`);
      return list;
    }
    console.log(`⚠️  Empty response from SIRS`);
    return [];
  } catch (error) {
    console.error('\n❌ SIRS API Read Error:', error.message);
    if (error.response) {
      console.error('Response Status:', error.response.status);
      console.error('Response Data:', JSON.stringify(error.response.data));
    }
    // Gagal read = abort SIRS phase, JANGAN return [] (memicu create duplikat)
    throw new Error('SIRS read failed: ' + error.message);
  }
};

const transformBedData = (bedData) => {
  const kapasitas = parseInt(bedData.kapasitas || 0);
  const tersedia = parseInt(bedData.tersedia || 0);
  const terpakai = Math.max(0, kapasitas - tersedia);
  
  return {
    id_tt: mapToIdTt(bedData),
    ruang: bedData.namaruang || '',
    jumlah_ruang: '1',
    jumlah: kapasitas.toString(),
    terpakai: terpakai.toString(),
    terpakai_suspek: '0',
    terpakai_konfirmasi: '0',
    antrian: '0',
    prepare: '0',
    prepare_plan: '0',
    covid: 0
  };
};

const createBed = async (bedData) => {
  try {
    const url = `${BASE_URL}/Fasyankes`;
    const sirsData = transformBedData(bedData);
    const res = await axios.post(url, sirsData, getAxiosConfig(60000));
    assertSirsOk(res.data, bedData.koderuang);
    process.stdout.write('.');
  } catch (error) {
    console.error(`\nError Create SIRS ${bedData.koderuang}:`, error.message);
    if (error.response) {
      console.error('Response:', JSON.stringify(error.response.data));
    }
    throw error;
  }
};

const updateBed = async (bedData, existingData = null) => {
  try {
    const url = `${BASE_URL}/Fasyankes`;
    const sirsData = transformBedData(bedData);
    
    if (existingData && existingData.id_t_tt) {
      sirsData.id_t_tt = existingData.id_t_tt;
    }
    if (existingData && existingData.id_tt) {
      sirsData.id_tt = existingData.id_tt; // ponytail: id_tt numerik milik SIRS selalu benar
    }

    const res = await axios.put(url, sirsData, getAxiosConfig(60000));
    assertSirsOk(res.data, bedData.koderuang);
    process.stdout.write('.');
  } catch (error) {
    console.error(`\nError Update SIRS ${bedData.koderuang}:`, error.message);
    if (error.response) {
      console.error('Response:', JSON.stringify(error.response.data));
    }
    throw error;
  }
};

const deleteBed = async (idTTt) => {
  try {
    const url = `${BASE_URL}/Fasyankes`;
    const payload = { id_t_tt: idTTt };
    await axios.delete(url, {
      ...getAxiosConfig(60000),
      data: payload
    });
    process.stdout.write('.');
  } catch (error) {
    console.error(`\nError Delete SIRS ${idTTt}:`, error.message);
    if (error.response) {
      console.error('Response:', JSON.stringify(error.response.data));
    }
    throw error;
  }
};

const deleteAllBeds = async () => {
  const currentBeds = await getRemoteBeds();
  console.log(`Deleting ${currentBeds.length} SIRS records...`);
  
  await processBatch(currentBeds, async (bed) => {
    if (bed.id_t_tt) {
      await deleteBed(bed.id_t_tt);
    }
  });
};

const processBatch = async (items, processFn, concurrency = 5) => {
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
  }
  
  console.log(`\n✅ Success: ${results.success} | ❌ Failed: ${results.failed}`);
  return results;
};

module.exports = {
  getBedReference,
  getRemoteBeds,
  createBed,
  updateBed,
  deleteBed,
  deleteAllBeds,
  processBatch,
  transformBedData
};
