#!/bin/sh
# PC 설치 파일 만들기: download/ScanQC_PC.zip 을 담은 ScanQC_Setup.exe (Go 만 있으면 됨 · 리눅스·맥에서도 빌드)
# 사용: sh installer/build.sh   →  download/ScanQC_Setup.exe
set -e
cd "$(dirname "$0")"
cp ../download/ScanQC_PC.zip payload.zip
unzip -p payload.zip ScanQC/static/app.ico > app.ico
python3 mkrsrc.py app.ico rsrc_windows_amd64.syso
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -H windowsgui" -o ../download/ScanQC_Setup.exe .
rm -f payload.zip app.ico rsrc_windows_amd64.syso
echo "완료: download/ScanQC_Setup.exe"
