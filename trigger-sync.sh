#!/bin/bash

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
NC='\033[0m'

HOST=${1:-${HOST:-10.10.20.116}}
PORT=${2:-${PORT:-3005}}

echo -e "${CYAN}==================================================${NC}"
echo -e "${CYAN}   MANUAL TRIGGER - BPJS BED SYNC                ${NC}"
echo -e "${CYAN}==================================================${NC}"

echo -e "\n${YELLOW}Mengirim request ke server...${NC}"
echo -e "Endpoint: ${CYAN}http://${HOST}:${PORT}/api/sync/now${NC}\n"

RESPONSE=$(curl -s -w "\n%{http_code}" "http://${HOST}:${PORT}/api/sync/now")
HTTP_CODE=$(echo "$RESPONSE" | tail -n 1)
BODY=$(echo "$RESPONSE" | sed '$d')

if [ "$HTTP_CODE" == "200" ]; then
    echo -e "${GREEN}✅ Sync berhasil dijalankan!${NC}\n"
    echo "$BODY" | jq '.' 2>/dev/null || echo "$BODY"
else
    echo -e "${YELLOW}⚠️  Status Code: $HTTP_CODE${NC}\n"
    echo "$BODY"
fi

echo -e "\n${CYAN}==================================================${NC}"
echo -e "Tips:"
echo -e "  • Cek log: ${CYAN}pm2 logs aplicares-sync${NC}"
echo -e "  • Cek status: ${CYAN}curl http://${HOST}:${PORT}/api/status${NC}"
echo -e "${CYAN}==================================================${NC}"

