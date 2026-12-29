# WoT Skin Studio

월드 오브 탱크(World of Tanks) 전차 3D 모델 위에 PNG 데칼을 직접 투영하고, 실시간으로 확인하면서 인게임용 HD/SD `.dds` 및 `.wotmod` 스킨 패키지로 내보내는 3D 데칼 스킨 에디터입니다.

- **웹 버전 바로 열기 (설치 불필요, Chrome/Edge)**: https://caffentrager.github.io/wot-skin-studio/

## 주요 기능

- **실제 월탱 클라이언트 직결**: 설치된 `World_of_Tanks` 폴더의 `.pkg` 아카이브에서 전차 3D 메시(`Hull`, `Turret`, `Gun`, `Chassis`)와 PBR 텍스처(`_AM`, `_ANM`, `_GMM`, `_AO`)를 직접 파싱해 조립합니다.
- **실시간 3D 데칼 투영 & GPU UV 베이킹**: PNG/WebP/JPG를 3D 전차 위로 드래그&드롭하면 즉시 UV 공간에 구워 표시하므로, 뷰포트 화면과 인게임 텍스처가 픽셀 단위로 일치합니다.
- **철선·예비궤도 자동 제외 & 3D 부속 선택 제외**: 월탱 공식 `_AO.dds` 제외 마스크로 견인 케이블·예비 궤도·소총·공구를 자동 제외하며, `X` 키(부속 제외 모드)로 원하는 3D 부품만 개별 클릭해 뺄 수 있습니다.
- **가려진 뒷면 차단 (24-bit Occlusion)**: 경사 포탑과 차체 사이드 스커트 단차에서도 위아래 잘림 없이, 반대편 관통 없이 투영합니다.
- **투영 방향 정렬 & 원형 포탑·포신 다이얼**: `평균 법선` / `카메라 시선` / `각도 고정` 정렬 및 `tanks.gg` 스타일 원형 포탑·포신 다이얼(실제 전차 부앙각·선회 제한 반영)을 지원합니다.
- **2D UV 전체 동시 보기**: 차체·포탑·포신·현가 텍스처를 우측 세로 스트립에서 한꺼번에 실시간 모니터링하고 UV 겹침 영역을 미리 확인할 수 있습니다.
- **1차 베이스 도색 & 원클릭 `.wotmod` Export**: 원본 웨더링·리벳 명암을 살린 베이스 도색과 HD(`_hd.dds`, top mip) + SD(`.dds`, full mipmap chain) 자동 쌍 출력을 지원합니다.

---

## 배포 및 실행 방식 (2가지 모두 지원)

### 1. 웹 버전 (GitHub Pages — 설치 불필요)
- **라이브 주소**: https://caffentrager.github.io/wot-skin-studio/
- `docs/` 폴더가 완전 정적 웹 앱으로 빌드되어 GitHub Pages(`main` 브랜치 `/docs`)로 배포됩니다.
- **Chrome / Edge**에서 접속해 본인 PC의 `World_of_Tanks` 폴더만 선택하면 서버 없이 100% 브라우저 내부에서 `.pkg` 인덱싱, 3D 렌더링, Web Worker DXT1/DXT5 압축, `.wotmod` 다운로드까지 동작합니다. (게임 파일은 외부로 전송되지 않습니다.)

### 2. 로컬 실행 버전 (Python + DirectXTex `texconv.exe`)
- Windows에서 **`start.bat`** 를 더블클릭하면 가상환경 생성, 패키지 설치, `texconv.exe` 다운로드 후 `http://127.0.0.1:8765`가 자동으로 열립니다.
- 로컬 버전에서는 DirectXTex `texconv.exe` 초고속 DDS 압축과 **`mods/<버전>/` 원클릭 직접 설치** 및 **`res_mods/<버전>/` 직접 복사**를 추가로 지원합니다.

```bash
# 정적 GitHub Pages(docs/) 동기화 리빌드
python tools/build_gh_pages.py
```

## 단축키

| 단축키 | 기능 |
| --- | --- |
| `1` | 표면 따라 이동 |
| `W` / `E` / `R` | 3D 이동 / 회전 / 크기 기즈모 |
| `X` | 3D 부속 클릭 제외 모드 |
| `Alt + 드래그` | 어느 모드에서나 표면 즉시 이동 |
| `Ctrl + Z` / `Ctrl + Y` | 실행 취소 / 다시 실행 |
| `Del` | 선택된 데칼 삭제 |
| `ESC` | 배치/제외 모드 및 모달 닫기 |

---

## 라이선스 (License)

본 프로젝트는 **MIT + No Capture License (MITNC-1.1)** (`SPDX-License-Identifier: LicenseRef-MITNC-1.1`) 하에 배포됩니다. 전문은 [`LICENSE`](LICENSE) 파일을 참고하세요.

### 서드파티 고지 (Third-Party Notices)
- **Three.js** (`static/vendor/`): MIT License
- **Microsoft DirectXTex (`texconv.exe`)**: MIT License (로컬 실행 시 `start.bat`가 자동 다운로드)
- **UI 디자인 가이드 (`unslop`)**: Creative Commons Attribution 4.0 (CC-BY-4.0), Damir Sokolovsky (`@heydamir`)
- World of Tanks 및 관련 전차 에셋의 저작권은 Wargaming.net에 있으며, 본 도구는 사용자가 직접 보유한 로컬 클라이언트의 파일을 읽어 스킨을 제작하는 비공식 에디터입니다.
