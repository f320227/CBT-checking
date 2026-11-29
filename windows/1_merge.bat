@echo off
chcp 65001 > nul
rem 1단계: 모아 둔 응시자별 파일(data\private\collected)을 분석용 파일로 정리
cd /d "%~dp0.."
where node > nul 2> nul || (echo [안내] Node.js가 없습니다. https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행하세요. & pause & exit /b 1)
if not exist "data\private\collected" mkdir "data\private\collected"
node cli\merge-results.mjs --in data\private\collected --out data\private
echo.
echo 결과 파일 위치: data\private
pause
