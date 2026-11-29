@echo off
chcp 65001 > nul
rem 2단계: data\private의 responses.csv, reference_responses.csv, answer_key.csv로 엔진 실행 (조건표는 읽지 않음)
cd /d "%~dp0.."
where node > nul 2> nul || (echo [안내] Node.js가 없습니다. https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행하세요. & pause & exit /b 1)
node cli\run-engine.mjs --data-dir data\private --out-dir results\private
echo.
echo 결과 파일 위치: results\private
pause
