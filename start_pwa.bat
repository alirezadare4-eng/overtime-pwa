@echo off
chcp 65001 >nul
title اجرای محلی برنامه اضافه کاری (PWA)
cd /d "%~dp0"
echo ========================================================
echo     🚀 در حال اجرای وب‌سرور محلی برای PWA اضافه کاری...
echo ========================================================
echo.
echo  💻 در کامپیوتر:   http://localhost:5000
echo  📱 در گوشی:       http://192.168.10.190:5000
echo.
echo برای خروج پنجره را ببندید.
echo ========================================================

start http://localhost:5000

if exist "D:\ai app\.venv\Scripts\python.exe" (
    "D:\ai app\.venv\Scripts\python.exe" -m http.server 5000
) else (
    python -m http.server 5000
)
pause
