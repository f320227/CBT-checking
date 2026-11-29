@echo off
chcp 65001 > nul
rem 실험 전 고정 기록(freeze.json)과 지금 파일(규칙·문항·엔진)이 같은지 확인
cd /d "%~dp0.."
where node > nul 2> nul || (echo [안내] Node.js가 없습니다. https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행하세요. & pause & exit /b 1)
node cli\freeze-check.mjs
pause
