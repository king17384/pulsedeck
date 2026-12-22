@echo off
rem Startet den lokalen Server und oeffnet PulseDeck im Browser. Fenster offen lassen.
cd /d "%~dp0"
start "" http://127.0.0.1:5188/
node server.mjs
pause
