#!/bin/bash

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
RED='\033[0;31m'
NC='\033[0m'

SERVER_IP="10.10.20.116"
SERVER_PORT="3005"

echo -e "${CYAN}==================================================${NC}"
echo -e "${CYAN}   TRIGGER REMOTE - BPJS BED SYNC                ${NC}"
echo -e "${CYAN}==================================================${NC}"

echo -e "\n${YELLOW}📡 Mengirim request ke server remote...${NC}"
echo -e "Server: ${CYAN}${SERVER_IP}:${SERVER_PORT}${NC}"
echo -e "Endpoint: ${CYAN}/api/sync/now${NC}\n"

RESPONSE=$(curl -s -w "\n%{http_code}" --connect-timeout 10 "http://${SERVER_IP}:${SERVER_PORT}/api/sync/now")
HTTP_CODE=$(echo "$RESPONSE" | tail -n 1)
BODY=$(echo "$RESPONSE" | sed '$d')

if [ "$HTTP_CODE" == "200" ]; then
    echo -e "${GREEN}✅ Sync berhasil dijalankan di server!${NC}\n"
    echo "$BODY" | jq '.' 2>/dev/null || echo "$BODY"
elif [ "$HTTP_CODE" == "000" ]; then
    echo -e "${RED}❌ Tidak dapat terhubung ke server!${NC}"
    echo -e "${YELLOW}Pastikan:${NC}"
    echo -e "  1. Server sudah running (pm2 status)"
    echo -e "  2. Port ${SERVER_PORT} terbuka"
    echo -e "  3. Aplikasi sudah di-deploy di server\n"
else
    echo -e "${YELLOW}⚠️  Status Code: $HTTP_CODE${NC}\n"
    echo "$BODY"
fi

echo -e "\n${CYAN}==================================================${NC}"
echo -e "Tips:"
echo -e "  • Cek status remote: ${CYAN}curl http://${SERVER_IP}:${SERVER_PORT}/api/status${NC}"
echo -e "  • SSH ke server: ${CYAN}ssh root@${SERVER_IP}${NC}"
echo -e "  • Cek log di server: ${CYAN}pm2 logs aplicares-sync${NC}"
echo -e "${CYAN}==================================================${NC}"

