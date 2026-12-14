#!/usr/bin/env bash
#
# sync-all.sh — Kirim SEMUA data bed ke BPJS Aplicares + SIRS (SIRANAP)
#
# Dibuat untuk cron-bed-bpjs (RSUP Surabaya).
#
# PERINGATAN PENTING
# ------------------
# Skrip ini melakukan sinkronisasi PENUH (bukan inkremental):
#   - BPJS : hapus semua bed remote -> buat ulang semua bed dari Oracle
#   - SIRS : cocokkan per (id_tt|ruang), update bila ada, create bila belum
#
# Pola "delete-all + create-all" mengirim puluhan request beruntun dan
# TERBUKTI bisa memicu WAF/rate-limit BPJS (403). Karena itu skrip ini:
#   * punya JEDA antar batch (default 1500ms) supaya tidak dianggap flood
#   * punya mode --dry-run untuk melihat rencana TANPA mengirim apa pun
#   * berhenti otomatis bila BPJS membalas 403 (mencegah memperpanjang blokir)
#
# Pemakaian:
#   ./sync-all.sh --dry-run          # lihat rencana saja (AMAN, default aman)
#   ./sync-all.sh --bpjs             # sync ke BPJS saja
#   ./sync-all.sh --sirs             # sync ke SIRS saja
#   ./sync-all.sh --all              # sync ke BPJS + SIRS
#   ./sync-all.sh --all --delay 3000 # jeda lebih longgar antar batch
#   ./sync-all.sh --all --force      # tetap jalan walau probe BPJS 403
#
# Tanpa argumen -> hanya menampilkan bantuan (sengaja, agar tidak salah tembak).
#
set -o pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR" || { echo "Gagal masuk ke $APP_DIR"; exit 1; }

GREEN='\033[0;32m'; RED='\033[0;31m'; YELLOW='\033[1;33m'
CYAN='\033[0;36m'; BOLD='\033[1m'; NC='\033[0m'

DO_BPJS=0; DO_SIRS=0; DRY_RUN=0; FORCE=0; DELAY=1500

usage() {
  cat <<'EOF'
sync-all.sh — Kirim semua data bed ke BPJS + SIRS

  --bpjs            Sinkronkan ke BPJS Aplicares saja
  --sirs            Sinkronkan ke SIRS (SIRANAP) saja
  --all             Sinkronkan ke BPJS dan SIRS
  --dry-run         Tampilkan rencana, TIDAK mengirim apa pun (aman)
  --delay <ms>      Jeda antar batch dalam milidetik (default 1500)
  --force           Lanjut walau probe BPJS menunjukkan 403
  -h, --help        Tampilkan bantuan ini

Contoh:
  ./sync-all.sh --dry-run
  ./sync-all.sh --all
  ./sync-all.sh --bpjs --delay 3000

Status BPJS bisa dipantau tanpa mengirim data: ./probe-bpjs.sh
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --bpjs)    DO_BPJS=1 ;;
    --sirs)    DO_SIRS=1 ;;
    --all)     DO_BPJS=1; DO_SIRS=1 ;;
    --dry-run) DRY_RUN=1 ;;
    --force)   FORCE=1 ;;
    --delay)   shift; DELAY="${1:-1500}" ;;
    -h|--help) usage; exit 0 ;;
    *) echo -e "${RED}Argumen tidak dikenal: $1${NC}"; echo; usage; exit 2 ;;
  esac
  shift
done

if [ $DO_BPJS -eq 0 ] && [ $DO_SIRS -eq 0 ]; then
  usage
  exit 0
fi

echo -e "${CYAN}==================================================${NC}"
echo -e "${CYAN}${BOLD}   SYNC SEMUA DATA BED — BPJS + SIRS             ${NC}"
echo -e "${CYAN}==================================================${NC}"
echo -e "Waktu   : $(date '+%Y-%m-%d %H:%M:%S %Z')"
echo -e "Target  : BPJS=$([ $DO_BPJS -eq 1 ] && echo YA || echo tidak)  SIRS=$([ $DO_SIRS -eq 1 ] && echo YA || echo tidak)"
echo -e "Mode    : $([ $DRY_RUN -eq 1 ] && echo "${YELLOW}DRY-RUN (tidak mengirim apa pun)${NC}" || echo "LIVE")"
echo -e "Jeda    : ${DELAY}ms antar batch"
echo -e "${CYAN}==================================================${NC}"

# --- 0. Sanity check: service, DB, dependensi -------------------------------
if ! command -v node >/dev/null 2>&1; then
  echo -e "${RED}❌ Node.js tidak ditemukan.${NC}"; exit 1
fi
if [ ! -d node_modules ]; then
  echo -e "${RED}❌ node_modules tidak ada. Jalankan: npm install${NC}"; exit 1
fi
if [ ! -f .env ]; then
  echo -e "${RED}❌ .env tidak ditemukan.${NC}"; exit 1
fi

# --- 1. Pra-terbang: cek BPJS dulu sebelum kirim (kecuali --force) ----------
if [ $DO_BPJS -eq 1 ] && [ $DRY_RUN -eq 0 ] && [ $FORCE -eq 0 ]; then
  echo -e "\n${YELLOW}[Pra-cek] Memastikan BPJS dapat diakses...${NC}"
  PROBE_CODE=$(curl -s -o /dev/null -w "%{http_code}" --max-time 20 \
    "https://new-api.bpjs-kesehatan.go.id/" 2>/dev/null)
  if [ "$PROBE_CODE" = "403" ]; then
    echo -e "${RED}❌ BPJS membalas 403 — permintaan akan ditolak.${NC}"
    echo -e "${YELLOW}   Sync BPJS DIBATALKAN untuk mencegah memperpanjang blokir WAF.${NC}"
    echo -e "   Pantau status dengan: ${CYAN}./probe-bpjs.sh --watch${NC}"
    echo -e "   Paksa jalan (tidak disarankan): ${CYAN}./sync-all.sh --all --force${NC}"
    DO_BPJS=0
    [ $DO_SIRS -eq 0 ] && { echo -e "\nTidak ada target tersisa. Selesai."; exit 1; }
  elif [ "$PROBE_CODE" = "000" ]; then
    echo -e "${YELLOW}⚠️  Tidak dapat menjangkau BPJS (timeout). Sync BPJS dibatalkan.${NC}"
    DO_BPJS=0
    [ $DO_SIRS -eq 0 ] && { echo -e "\nTidak ada target tersisa. Selesai."; exit 1; }
  else
    echo -e "${GREEN}✅ BPJS merespons (HTTP ${PROBE_CODE}).${NC}"
  fi
fi

# --- 2. Jalankan sync lewat Node (pakai modul aplikasi yang sama) ----------
TARGET_BPJS=$DO_BPJS
TARGET_SIRS=$DO_SIRS
export TARGET_BPJS TARGET_SIRS DRY_RUN DELAY

node "$APP_DIR/sync-all.js"
RC=$?

echo -e "\n${CYAN}==================================================${NC}"
if [ $RC -eq 0 ]; then
  echo -e "${GREEN}✅ Selesai.${NC}"
else
  echo -e "${RED}❌ Selesai dengan error (kode $RC).${NC}"
fi
echo -e "Log service : ${CYAN}pm2 logs aplicares-sync --lines 80${NC}"
echo -e "${CYAN}==================================================${NC}"
exit $RC
