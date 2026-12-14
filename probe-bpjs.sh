#!/usr/bin/env bash
#
# probe-bpjs.sh — Pantau status akses BPJS Aplicares TANPA mengirim data
#
# Kenapa ada skrip ini:
#   Saat BPJS memblokir (403 dari WAF/F5), mengirim sync berulang justru
#   berisiko memperpanjang blokir. Probe ini hanya melakukan SATU request
#   ringan (GET root) untuk memeriksa apakah akses sudah pulih — jauh lebih
#   ringan daripada sync penuh, dan tidak menyentuh endpoint data bed.
#
# Pemakaian:
#   ./probe-bpjs.sh                 # cek sekali
#   ./probe-bpjs.sh --watch         # cek terus tiap 15 menit (Ctrl+C berhenti)
#   ./probe-bpjs.sh --watch --interval 5
#   ./probe-bpjs.sh --history       # tampilkan riwayat hasil probe
#   ./probe-bpjs.sh --json          # keluaran JSON (untuk integrasi)
#
# Exit code:
#   0 = BPJS dapat diakses (bukan 403)
#   1 = BPJS menolak (403/401)
#   2 = tidak dapat menjangkau (network/timeout)
#
set -o pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOG_FILE="$SCRIPT_DIR/logs/bpjs-probe.log"
URL="${BPJS_PROBE_URL:-https://new-api.bpjs-kesehatan.go.id/}"
INTERVAL_MIN=15
WATCH=0
JSON=0

while [ $# -gt 0 ]; do
  case "$1" in
    --watch)      WATCH=1 ;;
    --interval)   shift; INTERVAL_MIN="${1:-15}" ;;
    --json)       JSON=1 ;;
    --history)    [ -f "$LOG_FILE" ] && tail -n 40 "$LOG_FILE" || echo "Belum ada riwayat."; exit 0 ;;
    -h|--help)    sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Argumen tidak dikenal: $1"; exit 64 ;;
  esac
  shift
done

mkdir -p "$(dirname "$LOG_FILE")"

GREEN='\033[0;32m'; RED='\033[0;31m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; NC='\033[0m'

probe_once() {
  local ts code total ip verdict label
  ts="$(date '+%Y-%m-%d %H:%M:%S %Z')"

  read -r code total ip <<<"$(curl -s -o /dev/null \
      -w '%{http_code} %{time_total} %{remote_ip}' --max-time 20 "$URL" 2>/dev/null)"
  code="${code:-000}"; total="${total:-0}"; ip="${ip:-unknown}"

  case "$code" in
    403|401) verdict=1; label="DIBLOKIR (HTTP $code)"; color="$RED" ;;
    000)     verdict=2; label="TIDAK TERJANGKAU (timeout/DNS)"; color="$RED" ;;
    2*|3*)   verdict=0; label="DAPAT DIAKSES (HTTP $code)"; color="$GREEN" ;;
    *)       verdict=0; label="Merespons (HTTP $code)"; color="$YELLOW" ;;
  esac

  printf '%s\thttp=%s\ttime=%ss\tip=%s\t%s\n' "$ts" "$code" "$total" "$ip" "$label" >> "$LOG_FILE"

  if [ "$JSON" -eq 1 ]; then
    printf '{"timestamp":"%s","http_code":"%s","time_total":"%s","remote_ip":"%s","reachable":%s,"blocked":%s}\n' \
      "$ts" "$code" "$total" "$ip" \
      "$([ "$verdict" -ne 2 ] && echo true || echo false)" \
      "$([ "$verdict" -eq 1 ] && echo true || echo false)"
  else
    echo -e "${color}▸ ${label}${NC}  ${CYAN}${ts}${NC}"
    echo -e "  respons ${total}s  via ${ip}"
    echo -e "  endpoint: ${URL}"
    if [ "$verdict" -eq 1 ]; then
      echo -e "  ${YELLOW}Jangan jalankan sync berulang — bisa memperpanjang blokir WAF.${NC}"
    elif [ "$verdict" -eq 0 ]; then
      echo -e "  ${GREEN}BPJS pulih. Jalankan: ./sync-all.sh --dry-run lalu ./sync-all.sh --all${NC}"
    fi
  fi

  return "$verdict"
}

if [ "$WATCH" -eq 1 ]; then
  echo -e "${CYAN}Memantau BPJS tiap ${INTERVAL_MIN} menit. Ctrl+C untuk berhenti.${NC}"
  echo -e "Riwayat: $LOG_FILE\n"
  while true; do
    probe_once; rc=$?
    # Berhenti otomatis begitu pulih — supaya tidak terus membebani WAF
    if [ "$rc" -eq 0 ]; then
      echo -e "\n${GREEN}✅ BPJS sudah pulih — pemantauan berhenti.${NC}"
      exit 0
    fi
    echo -e "  ${CYAN}cek lagi dalam ${INTERVAL_MIN} menit...${NC}\n"
    sleep $((INTERVAL_MIN * 60))
  done
else
  probe_once
  exit $?
fi
