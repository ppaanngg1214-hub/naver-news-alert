# VISION TRACKING HUD

A zero-build, fully client-side **vision tracking HUD** with two switchable analytical modes — a tactical telemetry dark UI in pure HTML/CSS/JS that runs straight from GitHub Pages (no bundler, no server).

> 모든 영상 처리는 **브라우저 안에서만** 실행됩니다. 카메라·업로드 영상은 어떤 서버로도 전송·저장되지 않습니다.

## Modes

### Mode A · 얼굴 478점 분석 `FACE HUD`
- **Real pipeline**: [`@mediapipe/tasks-vision`](https://www.npmjs.com/package/@mediapipe/tasks-vision) `FaceLandmarker` (478 landmarks + iris, `outputFaceBlendshapes`, `outputFacialTransformationMatrixes`, `numFaces: 1`), loaded lazily from jsDelivr CDN with GPU→CPU delegate fallback.
- **Demo feed** (default, no permission/model needed): animated 478-point wireframe face with pupils/gaze rays, 40-point lip contour, head-axis gizmo, realistic spikes.
- **Overlays**: tessellation wireframe · iris crosshairs + gaze vector (cyan → amber → crimson on sustained sideways glance > 0.6 s) · 40-point lip contour highlight · 3D head pose axis gizmo (pitch / yaw / roll) · bracket box with subject lock label.
- **Telemetry**: 시선 방향 (`CENTER / LEFT / RIGHT / UP / DOWN`, H/V ratio, sustained glance timer) · 고개 각도 (`PITCH / YAW / ROLL`) · 입술 움직임 (`OPEN / STRETCH / LIP Δ`) · 눈 깜빡임 (`BLINK / MIN`, count, eyeBlink) · 실험적 긴장도 참고 지수 (0–100 gauge, `안정 / 주의 / 변화 감지 / 데이터 부족`).
- **Rolling 30 s timeline waveform** (Gaze dev · Lip Δ · Tension) and **timestamped Signal Event Log** (sideways glance, rapid blink, high lip activity, head turn, tension rise).

### Mode B · 객체·동선 3D 레이더 `MOTION HUD`
- **Real pipeline**: TensorFlow.js + [`@tensorflow-models/coco-ssd`](https://www.npmjs.com/package/@tensorflow-models/coco-ssd) (`lite_mobilenet_v2`), loaded lazily from jsDelivr; lightweight ground-plane (X-Z) nearest-neighbour tracker with persistent IDs.
- **Demo street** (default): 6 synthetic walking targets with curved paths, stops, approach/recede speeds — persistent IDs (`T-01`…), smooth trailing paths, corner-bracket boxes, distance (z m from height), velocity (m/s), stop duration.
- **Two-colour behavioural rules** (Purple vs Amber) with **0.5 s hysteresis**:
  1. 접근 vs 이탈 (`Moving toward / away`)
  2. 빠른 이동 vs 느린 이동 (`Faster / slower than avg`)
  3. 정지 이력 vs 계속 이동 (`Stopped in last 6s / moving`)
  4. 우측 이동 vs 좌측 이동 (`Drifting right / left`)
  5. 단독 vs 인접 (`Alone / near someone`)
  6. 가까운 절반 vs 먼 절반 (`Nearest / farthest half`)
- **Live 3D perspective radar canvas**: tilted X-Z ground grid, ping-pong sweeping beam with blip flash, class-coloured blips, IDs, trails, velocity vectors.
- **Stats**: active target counter, rule split bar (`Purple N / Amber M`), avg / max speed, live 60 s speed sparkline, tracked-target roster, motion event log.

## Shared input bar
- `데모 모드` — starts active immediately; works offline / before any permission.
- `카메라 시작` — `getUserMedia({ facingMode })` live analysis, with front/rear toggle for mobile.
- `영상 파일 열기` — `<input type="file" accept="video/*">` with play/pause, seek slider and `0.25x / 0.5x / 1x / 2x` speed.
- `나이트 비전` — green phosphor filter.
- `캡처 저장` — PNG snapshot of the active canvas.
- `녹화` — `MediaRecorder` capture of the active canvas (WebM / MP4 when supported).
- `로그 저장` — JSON export (events + timeline samples); per-panel `CSV 내보내기` too.

## Privacy & honest limits
- **100 % local**: no uploads, no analytics, no cookies, no backend. Uploaded videos stay in browser memory.
- **Not a lie detector**: `긴장도 참고 지수 (Tension Index)` is an experimental visualisation that fuses behavioural signals (sustained sideways gaze, blink burst rate, lip motion energy, head-pose dynamics). It is **not** a scientific or legal deception test.
- **Not silent lip-reading**: `LIP Δ` measures visual lip-landmark movement energy only; it does not transcribe speech or infer words.
- Real (camera/video) modes need network access to download the CDN runtime + model files on first use (~a few MB to tens of MB). Demo modes need nothing.
- Head pose in camera mode is a geometric landmark estimate (roll from eye corners, yaw from nose vs cheek axis, pitch from nose vs eye–lip ratio) for visual telemetry, not calibrated motion capture.
- COCO-SSD covers common COCO classes (person, vehicles, animals…) and works best on clearly visible subjects; distance uses a pinhole focal estimate and a real-world height table, so it is approximate.
- Camera requires a secure context (HTTPS or localhost). Front-camera preview is not mirrored — direction labels are relative to the image frame.

## Run locally
Any static server works — no build step:

```bash
python3 -m http.server 8000
# → http://localhost:8000/
```

## Structure
```
index.html        markup + panel layout
css/style.css     tactical telemetry theme (obsidian / cyan / purple / amber, mobile-first)
js/main.js        controller: sources, mode tabs, render loop, export tools
js/face-core.js   face metrics schema, signal fusion tracker, shared HUD drawing helpers
js/face-demo.js   synthetic 478-pt wireframe face feed
js/face-real.js   MediaPipe FaceLandmarker pipeline + overlays
js/motion-core.js behavioural rules, 0.5 s hysteresis engine, event log
js/motion-demo.js synthetic street simulation + stage renderer
js/motion-real.js TF.js COCO-SSD detection + ground-plane tracker
js/radar.js       3D perspective X-Z radar renderer
js/charts.js      rolling timeline waveform + speed sparkline
js/ui.js          DOM telemetry bindings, logs, overlays
js/utils.js       math / formatting / download helpers
```

Zero dependencies at build time; the only runtime fetches are the opt-in CDN scripts for real camera/video analysis (MediaPipe Tasks Vision, TensorFlow.js, COCO-SSD) and the JetBrains Mono / Pretendard web fonts.
