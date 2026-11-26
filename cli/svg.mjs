// =============================================================================
// 산점도(SVG) 그리기 도우미 - CLI 전용 (엔진 핵심이 아님)
// -----------------------------------------------------------------------------
// 가로축 = A(시간 일정함), 세로축 = C(바닥 시간). 세트별로 패널을 나눕니다.
// 기준값은 점선으로, 점 옆에는 B(정답률) 숫자를 씁니다.
// 외부 패키지 없이 SVG 문자열을 직접 만듭니다.
// =============================================================================

const INK = '#191919';        // 본문 글자색
const INK_2 = '#666666';      // 보조 글자색
const GRID = '#e6e6e6';       // 격자선
const AXIS = '#9c9c9c';       // 축선
const FONT = "-apple-system, 'Apple SD Gothic Neo', 'Malgun Gothic', 'Noto Sans KR', sans-serif";

/** SVG 안에 넣을 글자 이스케이프 */
function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 보기 좋은 눈금 값 만들기 (0부터 max까지 4~6개) */
function niceTicks(max) {
  if (!(max > 0)) return [0, 1];
  const rough = max / 5;
  const pow = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= rough) || 10 * pow;
  const ticks = [];
  for (let v = 0; v <= max + step * 1e-9; v += step) ticks.push(Number(v.toFixed(10)));
  if (ticks[ticks.length - 1] < max) ticks.push(Number((ticks[ticks.length - 1] + step).toFixed(10)));
  return ticks;
}

/** 점 모양: circle(원) / triangle(삼각형) - 색만으로 구분하지 않도록 모양도 다르게 */
function marker(shape, x, y, color) {
  if (shape === 'triangle') {
    const r = 6;
    return `<path d="M${x.toFixed(1)},${(y - r).toFixed(1)} L${(x + r).toFixed(1)},${(y + r * 0.8).toFixed(1)} L${(x - r).toFixed(1)},${(y + r * 0.8).toFixed(1)} Z" fill="${color}" stroke="#ffffff" stroke-width="2"/>`;
  }
  return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5" fill="${color}" stroke="#ffffff" stroke-width="2"/>`;
}

/**
 * 산점도 SVG 문자열을 만듭니다.
 * @param opts.title    제목
 * @param opts.notices  맨 위 안내 문구 배열 (예: '합성 데이터(테스트용)')
 * @param opts.panels   [{ name, points:[{x,y,text,group,tooltip}], xLine, yLine, lineNote, hidden:[...] }]
 * @param opts.groups   [{ name, color, shape }] - 하나뿐이면 범례 없이 단색
 */
export function drawScatter({ title, notices = [], panels, groups }) {
  const panelW = 440;
  const panelH = 360;
  const margin = { top: 50, right: 70, bottom: 56, left: 64 };
  const plotW = panelW - margin.left - margin.right;
  const plotH = panelH - margin.top - margin.bottom;
  const gap = 24;
  const headerH = 40 + notices.length * 20 + (groups.length > 1 ? 26 : 0);
  const footerLines = panels.reduce((n, p) => Math.max(n, (p.hidden || []).length ? 1 : 0), 0) + 2;
  const width = Math.max(panels.length, 1) * (panelW + gap) + gap;
  const height = headerH + panelH + footerLines * 18 + 16;
  const groupMap = new Map(groups.map((g) => [g.name, g]));

  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${FONT}">`);
  out.push(`<rect width="100%" height="100%" fill="#ffffff"/>`);

  // 제목과 안내 문구
  let y = 26;
  out.push(`<text x="${gap}" y="${y}" font-size="16" font-weight="600" fill="${INK}">${esc(title)}</text>`);
  for (const n of notices) {
    y += 20;
    out.push(`<text x="${gap}" y="${y}" font-size="13" font-weight="600" fill="${INK}">⚠ ${esc(n)}</text>`);
  }
  // 범례 (그룹이 2개 이상일 때만)
  if (groups.length > 1) {
    y += 24;
    let lx = gap;
    for (const g of groups) {
      out.push(marker(g.shape, lx + 6, y - 4, g.color));
      out.push(`<text x="${lx + 18}" y="${y}" font-size="12" fill="${INK}">${esc(g.name)}</text>`);
      lx += 30 + g.name.length * 9;
    }
  }

  panels.forEach((p, idx) => {
    const ox = gap + idx * (panelW + gap);
    const oy = headerH;
    const px = ox + margin.left;
    const py = oy + margin.top;

    // 축 범위: 점과 기준선이 모두 들어가게
    const xs = p.points.map((d) => d.x).concat(p.xLine != null ? [p.xLine] : []);
    const ys = p.points.map((d) => d.y).concat(p.yLine != null ? [p.yLine] : []);
    const xTicks = niceTicks(Math.max(...xs, 0.1) * 1.08);
    const yTicks = niceTicks(Math.max(...ys, 1) * 1.08);
    const xMax = xTicks[xTicks.length - 1];
    const yMax = yTicks[yTicks.length - 1];
    const sx = (v) => px + (v / xMax) * plotW;
    const sy = (v) => py + plotH - (v / yMax) * plotH;

    out.push(`<g>`);
    out.push(`<text x="${px}" y="${oy + 18}" font-size="14" font-weight="600" fill="${INK}">${esc(p.name)}</text>`);

    // 격자와 눈금
    for (const t of yTicks) {
      out.push(`<line x1="${px}" x2="${px + plotW}" y1="${sy(t).toFixed(1)}" y2="${sy(t).toFixed(1)}" stroke="${GRID}" stroke-width="1"/>`);
      out.push(`<text x="${px - 8}" y="${(sy(t) + 4).toFixed(1)}" font-size="11" fill="${INK_2}" text-anchor="end">${t}</text>`);
    }
    for (const t of xTicks) {
      out.push(`<text x="${sx(t).toFixed(1)}" y="${py + plotH + 18}" font-size="11" fill="${INK_2}" text-anchor="middle">${t}</text>`);
    }
    out.push(`<line x1="${px}" x2="${px + plotW}" y1="${py + plotH}" y2="${py + plotH}" stroke="${AXIS}" stroke-width="1"/>`);
    out.push(`<line x1="${px}" x2="${px}" y1="${py}" y2="${py + plotH}" stroke="${AXIS}" stroke-width="1"/>`);
    out.push(`<text x="${px + plotW / 2}" y="${py + plotH + 40}" font-size="12" fill="${INK}" text-anchor="middle">A 시간 일정함 (변동계수, 낮을수록 일정)</text>`);
    out.push(`<text transform="translate(${ox + 16},${py + plotH / 2}) rotate(-90)" font-size="12" fill="${INK}" text-anchor="middle">C 바닥 시간 (가장 빠른 k문항 평균, 초)</text>`);

    // 기준값 점선
    if (p.xLine != null) {
      const x = sx(p.xLine).toFixed(1);
      out.push(`<line x1="${x}" x2="${x}" y1="${py}" y2="${py + plotH}" stroke="${INK_2}" stroke-width="1.5" stroke-dasharray="5 4"/>`);
      out.push(`<text x="${(+x + 4).toFixed(1)}" y="${py + 12}" font-size="11" fill="${INK_2}">A 기준 ${p.xLine.toFixed(3)}</text>`);
    }
    if (p.yLine != null) {
      const yy = sy(p.yLine).toFixed(1);
      out.push(`<line x1="${px}" x2="${px + plotW}" y1="${yy}" y2="${yy}" stroke="${INK_2}" stroke-width="1.5" stroke-dasharray="5 4"/>`);
      out.push(`<text x="${px + plotW + 4}" y="${(+yy + 4).toFixed(1)}" font-size="11" fill="${INK_2}">C 기준</text>`);
      out.push(`<text x="${px + plotW + 4}" y="${(+yy + 17).toFixed(1)}" font-size="11" fill="${INK_2}">${p.yLine.toFixed(1)}초</text>`);
    }
    if (p.lineNote) {
      out.push(`<text x="${px}" y="${py - 10}" font-size="11" fill="${INK_2}">${esc(p.lineNote)}</text>`);
    }

    // 점 + B 숫자 + 마우스를 올리면 보이는 설명(<title>)
    for (const d of p.points) {
      const g = groupMap.get(d.group) || groups[0];
      const cx = sx(d.x);
      const cy = sy(d.y);
      out.push(`<g><title>${esc(d.tooltip || '')}</title>`);
      out.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="10" fill="transparent"/>`);
      out.push(marker(g.shape, cx, cy, g.color));
      out.push(`<text x="${(cx + 8).toFixed(1)}" y="${(cy - 6).toFixed(1)}" font-size="10" fill="${INK_2}">${esc(d.text)}</text>`);
      out.push(`</g>`);
    }

    // 계산 불가로 그리지 못한 세션
    if ((p.hidden || []).length) {
      out.push(`<text x="${px}" y="${oy + panelH + 4}" font-size="11" fill="${INK_2}">A 또는 C 계산 불가로 표시하지 않음: ${esc(p.hidden.join(', '))}</text>`);
    }
    out.push(`</g>`);
  });

  out.push(`<text x="${gap}" y="${height - 12}" font-size="11" fill="${INK_2}">점 옆 숫자 = B(정답률). 점선 = 저장된 기준값. 점 위에 마우스를 올리면 세션 정보가 보입니다.</text>`);
  out.push(`</svg>`);
  return out.join('\n');
}

/**
 * 세션 결과(session_scores 행)를 세트별 패널 데이터로 바꿉니다.
 * @param rows        세션 결과 배열 ({session_id, set_id, A, B, C, stage, ...} 숫자 변환된 상태)
 * @param thresholds  thresholds.json 객체 (저장된 값 그대로 사용)
 * @param groupOf     세션 → 그룹 이름 (단색이면 항상 같은 이름)
 */
export function panelsFromSessions(rows, thresholds, groupOf) {
  const setIds = [...new Set(rows.map((r) => r.set_id))].sort();
  return setIds.map((setId) => {
    const inSet = rows.filter((r) => r.set_id === setId);
    const bySet = thresholds.by_set && thresholds.by_set[setId];
    const plotted = inSet.filter((r) => Number.isFinite(r.A) && Number.isFinite(r.C));
    const hidden = inSet.filter((r) => !(Number.isFinite(r.A) && Number.isFinite(r.C))).map((r) => r.session_id);
    return {
      name: `세트 ${setId}`,
      points: plotted.map((r) => ({
        x: r.A, y: r.C, group: groupOf(r),
        text: Number.isFinite(r.B) ? r.B.toFixed(2) : '-',
        tooltip: `${r.session_id} (좌석 ${r.seat_id}) · ${r.summary} · A ${r.A.toFixed(3)} / B ${Number.isFinite(r.B) ? r.B.toFixed(3) : '계산 불가'} / C ${r.C.toFixed(1)}초`,
      })),
      xLine: bySet && bySet.A && bySet.A.value != null ? bySet.A.value : null,
      yLine: bySet && bySet.C && bySet.C.value != null ? bySet.C.value : null,
      lineNote: bySet
        ? `기준 세션 ${bySet.n_reference_sessions}개 · A ${bySet.A.rule_text} / C ${bySet.C.rule_text}`
        : 'same_round 모드: 세션마다 기준값이 달라 점선 생략',
      hidden,
    };
  });
}
