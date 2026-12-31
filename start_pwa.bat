@echo off
cd /d "%~dp0"
title Overtime PWA Server

if exist "D:\ai app\.venv\Scripts\python.exe" (
    "D:\ai app\.venv\Scripts\python.exe" server.py
) else (
    python server.py
)

pause
