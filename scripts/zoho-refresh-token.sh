#!/bin/sh
# One-time: turns the 10-minute code from the Zoho API console into a refresh token.
# Usage: ZOHO_CLIENT_ID=... ZOHO_CLIENT_SECRET=... ./scripts/zoho-refresh-token.sh <code>
curl -s -X POST "https://accounts.zoho.in/oauth/v2/token" \
  --data-urlencode "grant_type=authorization_code" \
  --data-urlencode "client_id=$ZOHO_CLIENT_ID" \
  --data-urlencode "client_secret=$ZOHO_CLIENT_SECRET" \
  --data-urlencode "code=$1"
echo
