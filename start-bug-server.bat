@echo off
title FarmNotes Local Bug Drop Server (Port 8787)
cd /d "%~dp0"
node bug-server.js
pause
