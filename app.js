import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';

// ============================================================================
// 1. Custom EXT_mesh_gpu_instancing Plugin for Blender glTF GPU Instanced Trees/Cars
// ============================================================================
function createGpuInstancingPlugin() {
  return (parser) => ({
    name: 'EXT_mesh_gpu_instancing',
    createNodeMesh(nodeIndex) {
      const json = parser.json;
      const nodeDef = json.nodes[nodeIndex];
      if (!nodeDef.extensions || !nodeDef.extensions.EXT_mesh_gpu_instancing || nodeDef.mesh === undefined) {
        return null;
      }
      const ext = nodeDef.extensions.EXT_mesh_gpu_instancing;
      const attrs = ext.attributes || {};
      const deps = [
        parser.getDependency('mesh', nodeDef.mesh),
        attrs.TRANSLATION !== undefined ? parser.getDependency('accessor', attrs.TRANSLATION) : Promise.resolve(null),
        attrs.ROTATION !== undefined ? parser.getDependency('accessor', attrs.ROTATION) : Promise.resolve(null),
        attrs.SCALE !== undefined ? parser.getDependency('accessor', attrs.SCALE) : Promise.resolve(null),
      ];

      return Promise.all(deps).then(([meshObj, tAcc, rAcc, sAcc]) => {
        const count = (tAcc || rAcc || sAcc).count;
        const pos = new THREE.Vector3();
        const quat = new THREE.Quaternion();
        const scl = new THREE.Vector3(1, 1, 1);
        const mat4 = new THREE.Matrix4();

        const primitives = [];
        if (meshObj.isMesh) {
          primitives.push(meshObj);
        } else {
          meshObj.traverse((child) => {
            if (child.isMesh) primitives.push(child);
          });
        }

        const group = new THREE.Group();
        group.name = nodeDef.name || 'InstancedGroup';

        for (const prim of primitives) {
          const inst = new THREE.InstancedMesh(prim.geometry, prim.material, count);
          inst.name = prim.name || group.name;
          inst.castShadow = true;
          inst.receiveShadow = true;

          for (let i = 0; i < count; i++) {
            if (tAcc) pos.fromBufferAttribute(tAcc, i); else pos.set(0, 0, 0);
            if (rAcc) quat.fromBufferAttribute(rAcc, i); else quat.set(0, 0, 0, 1);
            if (sAcc) scl.fromBufferAttribute(sAcc, i); else scl.set(1, 1, 1);
            mat4.compose(pos, quat, scl);
            inst.setMatrixAt(i, mat4);
          }
          inst.instanceMatrix.needsUpdate = true;
          inst.computeBoundingSphere();
          group.add(inst);
        }
        return group;
      });
    },
  });
}

// ============================================================================
// 2. Procedural Animated Atmospheric Cloud Sky Dome Shader (Day / Sunset / Night)
// ============================================================================
function createSkyDome() {
  const geo = new THREE.SphereGeometry(3800, 40, 24);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uZenithColor: { value: new THREE.Color('#276bc4') },
      uHorizonColor: { value: new THREE.Color('#b6d6f0') },
      uGroundColor: { value: new THREE.Color('#6b7a85') },
      uSunDir: { value: new THREE.Vector3(-0.52, 0.44, -0.73).normalize() },
      uSunColor: { value: new THREE.Color('#fff5dc') },
      uCloudColor: { value: new THREE.Color('#ffffff') },
      uCloudOpacity: { value: 0.72 },
      uStarIntensity: { value: 0.0 },
    },
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uZenithColor;
      uniform vec3 uHorizonColor;
      uniform vec3 uGroundColor;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uCloudColor;
      uniform float uCloudOpacity;
      uniform float uStarIntensity;
      varying vec3 vWorldDir;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }
      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = hash(i);
        float b = hash(i + vec2(1.0, 0.0));
        float c = hash(i + vec2(0.0, 1.0));
        float d = hash(i + vec2(1.0, 1.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }
      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        for (int i = 0; i < 5; i++) {
          v += a * noise(p);
          p *= 2.03;
          a *= 0.5;
        }
        return v;
      }

      void main() {
        vec3 dir = normalize(vWorldDir);
        float h = dir.y;
        vec3 col = h >= 0.0
          ? mix(uHorizonColor, uZenithColor, pow(clamp(h, 0.0, 1.0), 0.55))
          : mix(uHorizonColor, uGroundColor, clamp(-h * 3.5, 0.0, 1.0));

        // Sun glow & crisp disc
        float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
        col += uSunColor * pow(sunDot, 10.0) * 0.28;
        col += uSunColor * pow(sunDot, 420.0) * 1.4;

        // Perspective drifting cumulus clouds
        if (h > 0.015 && uCloudOpacity > 0.01) {
          vec2 uv = dir.xz / (h + 0.14) * 1.45 + vec2(uTime * 0.008, uTime * 0.004);
          float c1 = fbm(uv);
          float c2 = fbm(uv * 2.1 - vec2(uTime * 0.012, 0.0));
          float cloud = smoothstep(0.46, 0.78, c1 * 0.72 + c2 * 0.28);
          float horizonFade = smoothstep(0.02, 0.24, h);
          vec3 cTint = mix(uCloudColor * 0.88, uCloudColor, clamp(sunDot * 0.7 + 0.35, 0.0, 1.0));
          col = mix(col, cTint, cloud * horizonFade * uCloudOpacity);
        }

        // Subtle stars at night
        if (uStarIntensity > 0.01 && h > 0.05) {
          vec2 suv = floor(dir.xz / (h + 0.25) * 180.0);
          float st = step(0.994, hash(suv)) * smoothstep(0.05, 0.35, h);
          col += vec3(0.85, 0.92, 1.0) * st * uStarIntensity;
        }

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  return mesh;
}

// ============================================================================
// 3. Global State & Initialization
// ============================================================================
const isMobileDevice = window.innerWidth < 820 || /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const state = {
  tier: isMobileDevice ? 'lite' : 'hd',
  mood: 'afternoon',
  camMode: 'third',       // 'first' | 'third' | 'aerial'
  moveMode: 'walk',       // 'walk' | 'bike'
  data: null,
  campusRoot: null,
  playerGroup: null,
  studentMesh: null,
  bikeMesh: null,
  waterMaterials: [],
  nightEmissive: { warmGlass: [], lobbyGlass: [], lamps: [], floodlights: [] },

  // Player kinematic state (Three.js Y-up coords: X=East, Y=Up, Z=-North)
  pos: new THREE.Vector3(305.5, 0.25, -342),
  yaw: 0.45,
  pitch: 0.06,
  camDist: 7.5,
  aerialTarget: new THREE.Vector3(120, 0, -240),
  aerialDist: 340,
  aerialYaw: 0.65,
  aerialPitch: 0.62,
  walkPhase: 0,
  currentSpeed: 0,

  // Input states
  keys: new Set(),
  joyX: 0,
  joyY: 0,
  isDragging: false,
  dragMoved: false,
  lastPointerX: 0,
  lastPointerY: 0,
  pinchDist: 0,
};

// DOM refs
const wrap = document.getElementById('canvas-wrap');
const loadingOverlay = document.getElementById('loading-overlay');
const progressBar = document.getElementById('progress-bar');
const loadStatus = document.getElementById('load-status');
const loadPct = document.getElementById('load-pct');
const loadTierLabel = document.getElementById('load-tier-label');
const loadSwitchLite = document.getElementById('load-switch-lite');
const topBar = document.getElementById('top-bar');
const minimapPanel = document.getElementById('minimap-panel');
const bottomHint = document.getElementById('bottom-hint');
const joyZone = document.getElementById('joystick-zone');
const zoneIndicator = document.getElementById('zone-indicator');
const qualityLabel = document.getElementById('quality-label');
const coordReadout = document.getElementById('coord-readout');
const playerMarker = document.getElementById('player-marker');
const infoCard = document.getElementById('info-card');
const infoZone = document.getElementById('info-zone');
const infoTitle = document.getElementById('info-title');
const infoDesc = document.getElementById('info-desc');
const landmarkDrawer = document.getElementById('landmark-drawer');
const landmarkList = document.getElementById('landmark-list');

// ============================================================================
// 4. Three.js Renderer, Scene, Lights & PMREM Environment
// ============================================================================
const renderer = new THREE.WebGLRenderer({ antialias: !isMobileDevice, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobileDevice ? 1.5 : 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
wrap.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2('#c2dcf2', 0.00028);

const camera = new THREE.PerspectiveCamera(56, window.innerWidth / window.innerHeight, 0.35, 5200);
const skyDome = createSkyDome();
scene.add(skyDome);

// Lighting Rig (Sun + Hemisphere + Subtle Fill)
const hemiLight = new THREE.HemisphereLight('#b5d8ff', '#5d6b4e', 0.88);
scene.add(hemiLight);

const sunLight = new THREE.DirectionalLight('#fff2d6', 2.45);
sunLight.castShadow = true;
const shadowRes = isMobileDevice ? 1024 : 2048;
sunLight.shadow.mapSize.set(shadowRes, shadowRes);
sunLight.shadow.camera.near = 20;
sunLight.shadow.camera.far = 750;
const shadowExtent = isMobileDevice ? 130 : 190;
sunLight.shadow.camera.left = -shadowExtent;
sunLight.shadow.camera.right = shadowExtent;
sunLight.shadow.camera.top = shadowExtent;
sunLight.shadow.camera.bottom = -shadowExtent;
sunLight.shadow.bias = -0.00045;
sunLight.shadow.normalBias = 0.04;
scene.add(sunLight);
scene.add(sunLight.target);

// Dynamic PMREM reflection environment from our procedural sky dome!
const pmrem = new THREE.PMREMGenerator(renderer);
let envRT = null;
function rebuildEnvMap() {
  const envScene = new THREE.Scene();
  const envSky = skyDome.clone();
  envSky.material = skyDome.material;
  envScene.add(envSky);
  const newRT = pmrem.fromScene(envScene, 0.035);
  scene.environment = newRT.texture;
  if (envRT) envRT.dispose();
  envRT = newRT;
}

// Night warm player lantern / bike headlight (illuminates plaza, trees & bike smoothly at night!)
const playerLight = new THREE.PointLight('#ffd89b', 0, 42, 1.5);
scene.add(playerLight);

const MOOD_PRESETS = {
  afternoon: {
    zenith: '#1e66c4', horizon: '#bcddf5', ground: '#6d7b85',
    // True Tianjin (39°N) afternoon sun shining from SOUTH-SOUTHWEST (+Z = South in Three.js!)
    sunDir: new THREE.Vector3(-0.44, 0.52, 0.73).normalize(),
    sunColor: '#fff5df', sunIntensity: 2.65,
    hemiSky: '#c2e0ff', hemiGround: '#6c7a5b', hemiIntensity: 1.05,
    cloudColor: '#ffffff', cloudOpacity: 0.74, stars: 0.0,
    fogColor: '#c7e1f5', fogDensity: 0.00022, exposure: 1.08,
    playerLight: 0,
    emissive: { warm: 0.05, lobby: 0.06, lamp: 0.20, flood: 0.35 },
  },
  sunset: {
    zenith: '#2c487c', horizon: '#f5a562', ground: '#5e453b',
    sunDir: new THREE.Vector3(-0.85, 0.20, 0.48).normalize(),
    sunColor: '#ff9e4a', sunIntensity: 2.35,
    hemiSky: '#f6bc94', hemiGround: '#4c4048', hemiIntensity: 0.85,
    cloudColor: '#ffd6aa', cloudOpacity: 0.66, stars: 0.08,
    fogColor: '#e2ae88', fogDensity: 0.00030, exposure: 1.06,
    playerLight: 8,
    emissive: { warm: 1.25, lobby: 0.85, lamp: 2.2, flood: 2.6 },
  },
  night: {
    zenith: '#0a1630', horizon: '#1c335c', ground: '#121c2e',
    sunDir: new THREE.Vector3(0.38, 0.58, 0.72).normalize(),
    sunColor: '#9fc2ff', sunIntensity: 0.92,
    hemiSky: '#4a72b5', hemiGround: '#242e40', hemiIntensity: 1.15,
    cloudColor: '#2a4470', cloudOpacity: 0.32, stars: 0.95,
    fogColor: '#162745', fogDensity: 0.00030, exposure: 1.26,
    playerLight: 26,
    emissive: { warm: 1.65, lobby: 1.10, lamp: 3.6, flood: 4.5 },
  },
};

function applyMood(moodKey) {
  state.mood = moodKey;
  const p = MOOD_PRESETS[moodKey] || MOOD_PRESETS.afternoon;
  const u = skyDome.material.uniforms;
  u.uZenithColor.value.set(p.zenith);
  u.uHorizonColor.value.set(p.horizon);
  u.uGroundColor.value.set(p.ground);
  u.uSunDir.value.copy(p.sunDir);
  u.uSunColor.value.set(p.sunColor);
  u.uCloudColor.value.set(p.cloudColor);
  u.uCloudOpacity.value = p.cloudOpacity;
  u.uStarIntensity.value = p.stars;

  sunLight.color.set(p.sunColor);
  sunLight.intensity = p.sunIntensity;
  hemiLight.color.set(p.hemiSky);
  hemiLight.groundColor.set(p.hemiGround);
  hemiLight.intensity = p.hemiIntensity;
  scene.fog.color.set(p.fogColor);
  scene.fog.density = p.fogDensity;
  renderer.toneMappingExposure = p.exposure;
  playerLight.intensity = p.playerLight || 0;

  for (const m of state.nightEmissive.warmGlass) {
    m.emissive.set('#ffb152');
    m.emissiveIntensity = p.emissive.warm;
  }
  for (const m of state.nightEmissive.lobbyGlass) {
    m.emissive.set('#ffc578');
    m.emissiveIntensity = p.emissive.lobby;
  }
  for (const m of state.nightEmissive.lamps) {
    m.emissive.set('#ffd27d');
    m.emissiveIntensity = p.emissive.lamp;
  }
  for (const m of state.nightEmissive.floodlights) {
    m.emissive.set('#eef6ff');
    m.emissiveIntensity = p.emissive.flood;
  }

  rebuildEnvMap();
  document.querySelectorAll('#mood-group .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.mood === moodKey));
}

// ============================================================================
// 5. GLB Loaders & Photorealistic WebGL Material Enhancement
// ============================================================================
const dracoLoader = new DRACOLoader();
dracoLoader.setDecoderPath('./libs/draco/');
const gltfLoader = new GLTFLoader();
gltfLoader.setDRACOLoader(dracoLoader);
gltfLoader.register(createGpuInstancingPlugin());

function batchRepeatedMeshesToInstanced(root) {
  // Automatically convert repeated Tree/Car/Lamp/Bench nodes sharing geometry+material into GPU InstancedMesh
  // (Drops draw calls from ~2,400 to ~220 -> locked 60 FPS butter-smooth campus stroll!)
  root.updateMatrixWorld(true);
  const buckets = new Map();
  const toRemove = [];

  root.traverse((obj) => {
    if (!obj.isMesh || obj.isInstancedMesh) return;
    const pName = (obj.parent && obj.parent.name) || obj.name || '';
    if (!/^(Tree|Car_|StreetLamp_|Bench_|BikeParked_)/.test(pName) && !/^(Tree|Car_|StreetLamp_|Bench_|BikeParked_)/.test(obj.name)) return;
    const key = `${obj.geometry.uuid}|${obj.material.uuid}`;
    if (!buckets.has(key)) buckets.set(key, { geo: obj.geometry, mat: obj.material, list: [] });
    buckets.get(key).list.push(obj);
  });

  const batchGroup = new THREE.Group();
  batchGroup.name = 'GPU_Instanced_Foliage_Props';
  for (const { geo, mat, list } of buckets.values()) {
    if (list.length < 4) continue;
    const inst = new THREE.InstancedMesh(geo, mat, list.length);
    inst.castShadow = true;
    inst.receiveShadow = true;
    for (let i = 0; i < list.length; i++) {
      inst.setMatrixAt(i, list[i].matrixWorld);
      toRemove.push(list[i]);
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    batchGroup.add(inst);
  }
  for (const m of toRemove) {
    if (m.parent) m.parent.remove(m);
  }
  if (batchGroup.children.length > 0) root.add(batchGroup);
}

function enhanceLoadedScene(root) {
  batchRepeatedMeshesToInstanced(root);
  state.waterMaterials = [];
  state.nightEmissive = { warmGlass: [], lobbyGlass: [], lamps: [], floodlights: [] };
  const visitedMats = new Set();

  root.traverse((obj) => {
    if (!obj.isMesh && !obj.isInstancedMesh) return;
    const isGroundOrWater = obj.name.includes('Terrain') || obj.name.includes('Lakes') || obj.name.includes('Sports_Courts');
    obj.castShadow = !isGroundOrWater;
    obj.receiveShadow = true;

    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (!mat || visitedMats.has(mat)) continue;
      visitedMats.add(mat);
      const mn = mat.name || '';

      if (mn.startsWith('Mat_Foliage_')) {
        mat.alphaTest = 0.42;
        mat.transparent = false;
        mat.side = THREE.DoubleSide;
        mat.roughness = 0.64;
        mat.metalness = 0.0;
        mat.envMapIntensity = 0.7;
        mat.needsUpdate = true;
      } else if (mn === 'Mat_Fence_WireMeshAlpha') {
        mat.alphaTest = 0.35;
        mat.transparent = false;
        mat.side = THREE.DoubleSide;
        mat.needsUpdate = true;
      } else if (mn === 'Mat_Waterfall_Foam') {
        mat.transparent = true;
        mat.opacity = 0.88;
        mat.side = THREE.DoubleSide;
        mat.depthWrite = false;
      } else if (mn === 'Mat_Water_Lake') {
        mat.color.setRGB(0.05, 0.22, 0.32);
        mat.roughness = 0.08;
        mat.metalness = 0.28;
        mat.envMapIntensity = 1.85;
        if (mat.normalMap) {
          mat.normalMap.wrapS = THREE.RepeatWrapping;
          mat.normalMap.wrapT = THREE.RepeatWrapping;
          mat.normalScale.set(0.55, 0.55);
        }
        state.waterMaterials.push(mat);
      } else if (mn === 'Mat_Glass_BlueGym') {
        mat.color.setRGB(0.22, 0.52, 0.74);
        mat.roughness = 0.06;
        mat.metalness = 0.48;
        mat.envMapIntensity = 2.0;
      } else if (mn === 'Mat_Glass_GreenTint') {
        mat.color.setRGB(0.22, 0.62, 0.52);
        mat.roughness = 0.08;
        mat.metalness = 0.42;
        mat.envMapIntensity = 1.7;
      } else if (mn === 'Mat_Glass_Lobby') {
        mat.color.setRGB(0.28, 0.38, 0.46);
        mat.roughness = 0.06;
        mat.metalness = 0.46;
        mat.envMapIntensity = 1.9;
        state.nightEmissive.lobbyGlass.push(mat);
      } else if (mn === 'Mat_Glass_WarmLit') {
        mat.color.setRGB(0.55, 0.62, 0.68);
        mat.roughness = 0.08;
        mat.metalness = 0.38;
        mat.envMapIntensity = 1.7;
        state.nightEmissive.warmGlass.push(mat);
      } else if (mn.startsWith('Mat_Glass_')) {
        mat.color.setRGB(0.42, 0.54, 0.64);
        mat.roughness = 0.07;
        mat.metalness = 0.44;
        mat.envMapIntensity = 1.85;
      } else if (mn === 'Mat_Lamp_Glow') {
        state.nightEmissive.lamps.push(mat);
      } else if (mn === 'Mat_Floodlight_Glow') {
        state.nightEmissive.floodlights.push(mat);
      } else if (mn.startsWith('Mat_Car_')) {
        mat.envMapIntensity = 1.5;
      } else {
        mat.envMapIntensity = 0.55;
      }
    }
  });
}

function disposeHierarchy(root) {
  if (!root) return;
  scene.remove(root);
  root.traverse((obj) => {
    if (obj.geometry) obj.geometry.dispose();
    if (obj.material) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'alphaMap']) {
          if (m[k]) m[k].dispose();
        }
        m.dispose();
      }
    }
  });
}

let activeLoadToken = 0;
async function loadCampusTier(tier) {
  const token = ++activeLoadToken;
  state.tier = tier;
  const isHD = tier === 'hd';
  const modelUrl = isHD ? './models/tufe_hd.glb' : './models/tufe_lite.glb';
  const label = isHD ? '精细版 HD（真分枝叶片树 + 全细部）' : '流畅版 Lite（移动极速）';

  loadingOverlay.classList.remove('hidden', 'fade-out');
  progressBar.style.width = '5%';
  loadPct.textContent = '0%';
  loadStatus.textContent = `正在加载 ${isHD ? '精细版 HD' : '流畅版 Lite'} 校园模型...`;
  loadTierLabel.textContent = label;
  loadSwitchLite.style.display = isHD ? 'inline-block' : 'none';
  qualityLabel.textContent = isHD ? '精细版 HD' : '流畅版 Lite';

  try {
    const gltf = await new Promise((resolve, reject) => {
      gltfLoader.load(
        modelUrl,
        resolve,
        (xhr) => {
          if (token !== activeLoadToken) return;
          if (xhr.total > 0) {
            const pct = Math.min(96, Math.round((xhr.loaded / xhr.total) * 92) + 4);
            const mbLoaded = (xhr.loaded / 1048576).toFixed(1);
            const mbTotal = (xhr.total / 1048576).toFixed(1);
            progressBar.style.width = `${pct}%`;
            loadPct.textContent = `${pct}%`;
            loadStatus.textContent = `下载三维实景模型 (${mbLoaded} / ${mbTotal} MB)...`;
          }
        },
        reject
      );
    });

    if (token !== activeLoadToken) return;
    loadStatus.textContent = '正在装配实景光影与材质...';
    progressBar.style.width = '98%';

    disposeHierarchy(state.campusRoot);
    state.campusRoot = gltf.scene;
    enhanceLoadedScene(state.campusRoot);
    scene.add(state.campusRoot);
    applyMood(state.mood);

    progressBar.style.width = '100%';
    loadPct.textContent = '100%';
    setTimeout(() => {
      loadingOverlay.classList.add('fade-out');
      setTimeout(() => loadingOverlay.classList.add('hidden'), 450);
    }, 200);

    topBar.classList.remove('hidden');
    minimapPanel.classList.remove('hidden');
    bottomHint.classList.remove('hidden');
    if (isMobileDevice || 'ontouchstart' in window) {
      joyZone.classList.remove('hidden');
    }
  } catch (err) {
    console.error('Model load failed:', err);
    loadStatus.textContent = '模型加载失败，请刷新重试或切换流畅版。';
  }
}

async function loadPlayerAssets() {
  try {
    const gltf = await gltfLoader.loadAsync('./models/player_assets.glb');
    state.playerGroup = new THREE.Group();
    state.playerGroup.name = 'TUFE_Player_Avatar';
    gltf.scene.traverse((obj) => {
      if (obj.isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
      if (obj.name === 'Asset_TUFE_Student') state.studentMesh = obj;
      if (obj.name === 'Asset_TUFE_Bike') state.bikeMesh = obj;
    });
    if (state.studentMesh) {
      state.studentMesh.position.set(0, 0, 0);
      // Orient forward along -Z (facing direction when yaw == 0)
      state.studentMesh.rotation.y = Math.PI;
      state.playerGroup.add(state.studentMesh);
    }
    if (state.bikeMesh) {
      state.bikeMesh.position.set(0, 0, 0);
      state.bikeMesh.rotation.y = Math.PI;
      state.bikeMesh.visible = false;
      state.playerGroup.add(state.bikeMesh);
    }
    scene.add(state.playerGroup);
    updateAvatarVisibility();
  } catch (e) {
    console.warn('Player asset optional load warning:', e);
  }
}

// ============================================================================
// 6. 2D Polygon Collision Engine (Smooth Wall Sliding)
// ============================================================================
function pointInPolyXZ(x, z, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], zi = poly[i][1];
    const xj = poly[j][0], zj = poly[j][1];
    const intersect = ((zi > z) !== (zj > z)) && (x < ((xj - xi) * (z - zi)) / ((zj - zi) || 1e-9) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function isBlockedXZ(x, z) {
  if (!state.data) return false;
  if (x < -580 || x > 580 || z < -610 || z > 660) return true;
  const cols = state.data.colliders;
  for (let i = 0; i < cols.length; i++) {
    const c = cols[i];
    if (x < c.minx || x > c.maxx || z < c.minz || z > c.maxz) continue;
    if (!pointInPolyXZ(x, z, c.poly)) continue;
    // Allow walking inside open-air courtyards (e.g. East Campus Circular Atrium) & through ground entrance portals!
    if (c.hole && pointInPolyXZ(x, z, c.hole)) continue;
    if (c.openings) {
      let inOpening = false;
      for (let k = 0; k < c.openings.length; k++) {
        const o = c.openings[k];
        if (x >= o[0] && x <= o[2] && z >= o[1] && z <= o[3]) {
          inOpening = true;
          break;
        }
      }
      if (inOpening) continue;
    }
    return true;
  }
  return false;
}

// ============================================================================
// 7. Landmarks, Teleportation, Minimap & Building Click Cards
// ============================================================================
function teleportToLandmark(lm) {
  if (!lm) return;
  if (lm.birdseye) {
    setCameraMode('aerial');
    state.aerialTarget.set(lm.look[0], 0, lm.look[2]);
    const dx = lm.pos[0] - lm.look[0];
    const dy = lm.pos[1] - lm.look[1];
    const dz = lm.pos[2] - lm.look[2];
    state.aerialDist = Math.hypot(dx, dy, dz);
    state.aerialYaw = Math.atan2(dx, dz);
    state.aerialPitch = Math.asin(Math.min(0.95, Math.max(0.15, dy / Math.max(1, state.aerialDist))));
  } else {
    if (state.camMode === 'aerial') setCameraMode('third');
    state.pos.set(lm.pos[0], Math.max(0.12, lm.pos[1]), lm.pos[2]);
    const dx = lm.look[0] - lm.pos[0];
    const dz = lm.look[2] - lm.pos[2];
    // Yaw = 0 faces -Z; forward vector is (-sin(yaw), 0, -cos(yaw))
    state.yaw = Math.atan2(-dx, -dz);
    state.pitch = 0.08;
  }
  zoneIndicator.textContent = `📍 ${lm.zone} · ${lm.short}`;
  showInfoCard(lm.name, lm.zone, lm.desc);
  document.querySelectorAll('.lm-item').forEach((el) => el.classList.toggle('active', el.dataset.id === lm.id));
  if (isMobileDevice) landmarkDrawer.classList.add('closed');
}

function showInfoCard(title, zone, desc) {
  infoTitle.textContent = title;
  infoZone.textContent = zone || '天津财经大学';
  infoDesc.textContent = desc || '';
  infoCard.classList.remove('hidden');
}

function buildLandmarksAndMinimap() {
  const { landmarks, minimap } = state.data;
  landmarkList.innerHTML = '';
  const pinsWrap = document.getElementById('minimap-pins');
  pinsWrap.innerHTML = '';

  landmarks.forEach((lm) => {
    // Drawer button
    const btn = document.createElement('button');
    btn.className = 'lm-item';
    btn.dataset.id = lm.id;
    btn.innerHTML = `<span class="lm-icon">${lm.icon}</span><div><div class="lm-name">${lm.name}</div><div class="lm-zone">${lm.zone}</div></div>`;
    btn.addEventListener('click', () => teleportToLandmark(lm));
    landmarkList.appendChild(btn);

    // Minimap pin (skip high aerial pin)
    if (!lm.birdseye) {
      const u = (lm.pos[0] - minimap.minx) / (minimap.maxx - minimap.minx);
      const v = (lm.pos[2] - minimap.minz) / (minimap.maxz - minimap.minz);
      if (u >= 0.02 && u <= 0.98 && v >= 0.02 && v <= 0.98) {
        const pin = document.createElement('div');
        pin.className = 'mm-pin';
        pin.style.left = `${(u * 100).toFixed(2)}%`;
        pin.style.top = `${(v * 100).toFixed(2)}%`;
        pin.title = lm.name;
        pin.addEventListener('click', (e) => {
          e.stopPropagation();
          teleportToLandmark(lm);
        });
        pinsWrap.appendChild(pin);
      }
    }
  });

  // Click anywhere on satellite minimap -> instant teleport!
  const mmBox = document.getElementById('minimap-box');
  mmBox.addEventListener('click', (e) => {
    const rect = mmBox.getBoundingClientRect();
    const u = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const v = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const wx = minimap.minx + u * (minimap.maxx - minimap.minx);
    const wz = minimap.minz + v * (minimap.maxz - minimap.minz);
    if (state.camMode === 'aerial') {
      state.aerialTarget.set(wx, 0, wz);
    } else {
      state.pos.set(wx, 0.14, wz);
    }
    zoneIndicator.textContent = `📍 已传送至 (${Math.round(wx)}, ${Math.round(-wz)})`;
  });
}

function updateMinimapMarker() {
  if (!state.data) return;
  const { minimap } = state.data;
  const px = state.camMode === 'aerial' ? state.aerialTarget.x : state.pos.x;
  const pz = state.camMode === 'aerial' ? state.aerialTarget.z : state.pos.z;
  const u = Math.max(0.02, Math.min(0.98, (px - minimap.minx) / (minimap.maxx - minimap.minx)));
  const v = Math.max(0.02, Math.min(0.98, (pz - minimap.minz) / (minimap.maxz - minimap.minz)));
  playerMarker.style.left = `${(u * 100).toFixed(2)}%`;
  playerMarker.style.top = `${(v * 100).toFixed(2)}%`;
  // Yaw=0 looks North (top of minimap = 0deg); yaw>0 rotates CCW (left = -deg)
  const headingDeg = -THREE.MathUtils.radToDeg(state.camMode === 'aerial' ? state.aerialYaw : state.yaw);
  playerMarker.style.transform = `translate(-50%, -50%) rotate(${headingDeg.toFixed(1)}deg)`;
  coordReadout.textContent = `E ${Math.round(px)} · N ${Math.round(-pz)}`;
}

// ============================================================================
// 8. Camera & Avatar Mode Management
// ============================================================================
function updateAvatarVisibility() {
  if (!state.playerGroup) return;
  state.playerGroup.visible = state.camMode === 'third';
  if (state.bikeMesh) {
    state.bikeMesh.visible = state.moveMode === 'bike';
  }
  if (state.studentMesh) {
    state.studentMesh.position.y = state.moveMode === 'bike' ? 0.30 : 0.0;
    state.studentMesh.position.z = state.moveMode === 'bike' ? 0.14 : 0.0;
  }
}

function setCameraMode(mode) {
  state.camMode = mode;
  if (mode === 'aerial') {
    state.aerialTarget.set(state.pos.x, 0, state.pos.z);
    state.aerialDist = Math.max(120, Math.min(480, state.aerialDist));
  }
  updateAvatarVisibility();
  document.querySelectorAll('#cam-group .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.cam === mode));
}

function setMoveMode(mode) {
  state.moveMode = mode;
  updateAvatarVisibility();
  document.querySelectorAll('#move-group .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.move === mode));
}

// ============================================================================
// 9. Raycast Building Click Info Inspection
// ============================================================================
const raycaster = new THREE.Raycaster();
const ndcPointer = new THREE.Vector2();

function handleSceneClick(clientX, clientY) {
  if (!state.campusRoot || !state.data) return;
  ndcPointer.x = (clientX / window.innerWidth) * 2 - 1;
  ndcPointer.y = -(clientY / window.innerHeight) * 2 + 1;
  raycaster.setFromCamera(ndcPointer, camera);
  const hits = raycaster.intersectObjects(state.campusRoot.children, true);
  for (const hit of hits) {
    let cur = hit.object;
    while (cur) {
      const nm = cur.name || '';
      if (state.data.buildingInfo[nm]) {
        const info = state.data.buildingInfo[nm];
        showInfoCard(info.name, info.zone, info.desc);
        return;
      }
      // Fuzzy match Hero or TUFE prefix
      if (nm.startsWith('Hero_') || nm.startsWith('TUFE_') || nm.startsWith('Dorm_')) {
        const clean = nm.replace(/^(Hero_|TUFE_|Dorm_)/, '').replace(/_\d+$/, '').replace(/V\d+.*$/, '');
        showInfoCard(clean, '天津财经大学珠江道主校区', `你正位于 ${clean} 附近。点击左上角「地标传送」或右侧小地图可瞬间游览全校 12 大实景地标。`);
        return;
      }
      cur = cur.parent;
    }
  }
}

// ============================================================================
// 10. UI Event Wiring (Desktop Mouse/Keys + Mobile Touch Joystick)
// ============================================================================
function wireControls() {
  // Mood buttons
  document.querySelectorAll('#mood-group .seg-btn').forEach((b) => {
    b.addEventListener('click', () => applyMood(b.dataset.mood));
  });
  // Camera buttons
  document.querySelectorAll('#cam-group .seg-btn').forEach((b) => {
    b.addEventListener('click', () => setCameraMode(b.dataset.cam));
  });
  // Walk / Bike buttons
  document.querySelectorAll('#move-group .seg-btn').forEach((b) => {
    b.addEventListener('click', () => setMoveMode(b.dataset.move));
  });
  // Quality toggle
  document.getElementById('btn-quality').addEventListener('click', () => {
    loadCampusTier(state.tier === 'hd' ? 'lite' : 'hd');
  });
  loadSwitchLite.addEventListener('click', () => loadCampusTier('lite'));

  // Drawer, Minimap, Info & Help
  document.getElementById('btn-landmarks').addEventListener('click', () => landmarkDrawer.classList.toggle('closed'));
  document.getElementById('btn-close-drawer').addEventListener('click', () => landmarkDrawer.classList.add('closed'));
  document.getElementById('btn-minimap-toggle').addEventListener('click', () => minimapPanel.classList.toggle('hidden'));
  document.getElementById('info-close').addEventListener('click', () => infoCard.classList.add('hidden'));
  document.getElementById('btn-help').addEventListener('click', () => document.getElementById('help-modal').classList.remove('hidden'));
  document.getElementById('help-close').addEventListener('click', () => document.getElementById('help-modal').classList.add('hidden'));

  // Keyboard
  window.addEventListener('keydown', (e) => state.keys.add(e.code));
  window.addEventListener('keyup', (e) => state.keys.delete(e.code));
  window.addEventListener('blur', () => state.keys.clear());

  // Pointer drag look & click inspect on canvas
  const dom = renderer.domElement;
  dom.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    state.isDragging = true;
    state.dragMoved = false;
    state.lastPointerX = e.clientX;
    state.lastPointerY = e.clientY;
    dom.setPointerCapture(e.pointerId);
  });

  dom.addEventListener('pointermove', (e) => {
    if (!state.isDragging) return;
    const dx = e.clientX - state.lastPointerX;
    const dy = e.clientY - state.lastPointerY;
    state.lastPointerX = e.clientX;
    state.lastPointerY = e.clientY;
    if (Math.abs(dx) + Math.abs(dy) > 2) state.dragMoved = true;

    const sens = 0.0042;
    if (state.camMode === 'aerial') {
      state.aerialYaw -= dx * sens;
      state.aerialPitch = THREE.MathUtils.clamp(state.aerialPitch + dy * sens, 0.14, 1.46);
    } else {
      state.yaw -= dx * sens;
      state.pitch = THREE.MathUtils.clamp(state.pitch - dy * sens, -0.58, 0.78);
    }
  });

  dom.addEventListener('pointerup', (e) => {
    if (state.isDragging && !state.dragMoved) {
      handleSceneClick(e.clientX, e.clientY);
    }
    state.isDragging = false;
  });

  dom.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (state.camMode === 'aerial') {
      state.aerialDist = THREE.MathUtils.clamp(state.aerialDist * (1 + e.deltaY * 0.0012), 45, 920);
    } else if (state.camMode === 'third') {
      state.camDist = THREE.MathUtils.clamp(state.camDist + e.deltaY * 0.008, 3.2, 18.0);
    }
  }, { passive: false });

  // Multi-touch pinch zoom on mobile
  dom.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      state.pinchDist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
    }
  }, { passive: true });
  dom.addEventListener('touchmove', (e) => {
    if (e.touches.length === 2 && state.pinchDist > 0) {
      const nd = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
      const ratio = state.pinchDist / Math.max(10, nd);
      state.pinchDist = nd;
      if (state.camMode === 'aerial') {
        state.aerialDist = THREE.MathUtils.clamp(state.aerialDist * ratio, 45, 920);
      } else if (state.camMode === 'third') {
        state.camDist = THREE.MathUtils.clamp(state.camDist * ratio, 3.2, 18.0);
      }
    }
  }, { passive: true });

  // Virtual Joystick (Mobile Touch)
  const joyBase = document.getElementById('joystick-base');
  const joyKnob = document.getElementById('joystick-knob');
  let joyPointerId = null;
  const maxR = 38;

  const updateJoy = (cx, cy) => {
    const r = joyBase.getBoundingClientRect();
    const dx = cx - (r.left + r.width * 0.5);
    const dy = cy - (r.top + r.height * 0.5);
    const dist = Math.hypot(dx, dy);
    const clamped = Math.min(dist, maxR);
    const ang = Math.atan2(dy, dx);
    const ox = Math.cos(ang) * clamped;
    const oy = Math.sin(ang) * clamped;
    joyKnob.style.transform = `translate(calc(-50% + ${ox}px), calc(-50% + ${oy}px))`;
    state.joyX = ox / maxR;
    state.joyY = -oy / maxR; // up is positive forward!
  };

  joyBase.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    joyPointerId = e.pointerId;
    joyBase.setPointerCapture(e.pointerId);
    updateJoy(e.clientX, e.clientY);
  });
  joyBase.addEventListener('pointermove', (e) => {
    if (e.pointerId !== joyPointerId) return;
    e.stopPropagation();
    updateJoy(e.clientX, e.clientY);
  });
  const resetJoy = (e) => {
    if (e.pointerId !== joyPointerId) return;
    joyPointerId = null;
    state.joyX = 0;
    state.joyY = 0;
    joyKnob.style.transform = 'translate(-50%, -50%)';
  };
  joyBase.addEventListener('pointerup', resetJoy);
  joyBase.addEventListener('pointercancel', resetJoy);

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });
}

// ============================================================================
// 11. Main 60 FPS Animation & Physics Loop
// ============================================================================
const clock = new THREE.Clock();
let nearestZoneTimer = 0;

function updateMovementAndCamera(dt) {
  let fwd = state.joyY;
  let strafe = state.joyX;
  if (state.keys.has('KeyW') || state.keys.has('ArrowUp')) fwd += 1;
  if (state.keys.has('KeyS') || state.keys.has('ArrowDown')) fwd -= 1;
  if (state.keys.has('KeyD') || state.keys.has('ArrowRight')) strafe += 1;
  if (state.keys.has('KeyA') || state.keys.has('ArrowLeft')) strafe -= 1;

  const sprint = state.keys.has('ShiftLeft') || state.keys.has('ShiftRight');
  const mag = Math.hypot(fwd, strafe);
  if (mag > 1) { fwd /= mag; strafe /= mag; }

  if (state.camMode === 'aerial') {
    const panSpeed = (state.aerialDist * 0.55) * (sprint ? 1.8 : 1.0) * dt;
    const sinY = Math.sin(state.aerialYaw);
    const cosY = Math.cos(state.aerialYaw);
    state.aerialTarget.x += (-sinY * fwd + cosY * strafe) * panSpeed;
    state.aerialTarget.z += (-cosY * fwd - sinY * strafe) * panSpeed;
    state.aerialTarget.x = THREE.MathUtils.clamp(state.aerialTarget.x, -680, 680);
    state.aerialTarget.z = THREE.MathUtils.clamp(state.aerialTarget.z, -700, 720);

    if (state.keys.has('KeyE') || state.keys.has('Space')) state.aerialDist = Math.min(920, state.aerialDist + 160 * dt);
    if (state.keys.has('KeyQ') || state.keys.has('KeyC')) state.aerialDist = Math.max(45, state.aerialDist - 160 * dt);

    const hDist = Math.cos(state.aerialPitch) * state.aerialDist;
    const vDist = Math.sin(state.aerialPitch) * state.aerialDist;
    camera.position.set(
      state.aerialTarget.x + Math.sin(state.aerialYaw) * hDist,
      vDist,
      state.aerialTarget.z + Math.cos(state.aerialYaw) * hDist
    );
    camera.lookAt(state.aerialTarget);
    return;
  }

  // Ground Walk / Bike Physics with smooth wall sliding!
  const baseSpeed = state.moveMode === 'bike' ? 15.5 : 6.4;
  const speed = baseSpeed * (sprint ? 1.65 : 1.0);
  const sinY = Math.sin(state.yaw);
  const cosY = Math.cos(state.yaw);
  const dx = (-sinY * fwd + cosY * strafe) * speed * dt;
  const dz = (-cosY * fwd - sinY * strafe) * speed * dt;

  // Axis-separated sliding collision
  if (Math.abs(dx) > 1e-5 && !isBlockedXZ(state.pos.x + dx, state.pos.z)) {
    state.pos.x += dx;
  }
  if (Math.abs(dz) > 1e-5 && !isBlockedXZ(state.pos.x, state.pos.z + dz)) {
    state.pos.z += dz;
  }
  state.currentSpeed = mag * speed;

  // Update 3D TUFE Student / Bike Avatar
  if (state.playerGroup) {
    state.playerGroup.position.copy(state.pos);
    state.playerGroup.rotation.y = state.yaw;
    if (mag > 0.08) {
      state.walkPhase += dt * (state.moveMode === 'bike' ? 10.0 : 8.5);
      const bob = Math.abs(Math.sin(state.walkPhase)) * (state.moveMode === 'bike' ? 0.03 : 0.08);
      state.playerGroup.position.y = state.pos.y + bob;
      state.playerGroup.rotation.z = -strafe * (state.moveMode === 'bike' ? 0.14 : 0.04);
    } else {
      state.playerGroup.rotation.z *= 0.85;
    }
  }

  // Camera placement (1st-person eye level OR 3rd-person over-shoulder!)
  if (state.camMode === 'first') {
    const eyeH = state.moveMode === 'bike' ? 1.85 : 1.68;
    camera.position.set(state.pos.x, state.pos.y + eyeH, state.pos.z);
    const lookDir = new THREE.Vector3(
      -Math.sin(state.yaw) * Math.cos(state.pitch),
      Math.sin(state.pitch),
      -Math.cos(state.yaw) * Math.cos(state.pitch)
    );
    camera.lookAt(camera.position.clone().add(lookDir));
  } else {
    const target = new THREE.Vector3(state.pos.x, state.pos.y + 1.85, state.pos.z);
    const camPitch = THREE.MathUtils.clamp(-state.pitch + 0.18, 0.06, 0.82);
    const hd = Math.cos(camPitch) * state.camDist;
    const vd = Math.sin(camPitch) * state.camDist;
    camera.position.set(
      target.x + Math.sin(state.yaw) * hd,
      Math.max(0.8, target.y + vd),
      target.z + Math.cos(state.yaw) * hd
    );
    camera.lookAt(target);
  }
}

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(0.05, clock.getDelta());
  const elapsed = clock.elapsedTime;

  updateMovementAndCamera(dt);

  // Keep sky dome centered on camera & animate drifting clouds
  skyDome.position.copy(camera.position);
  skyDome.material.uniforms.uTime.value = elapsed;

  // Keep sun shadow frustum centered near player & position warm night lantern
  const focus = state.camMode === 'aerial' ? state.aerialTarget : state.pos;
  playerLight.position.set(state.pos.x, state.pos.y + 3.2, state.pos.z);
  const sunDir = skyDome.material.uniforms.uSunDir.value;
  sunLight.target.position.set(focus.x, 0, focus.z);
  sunLight.position.set(focus.x + sunDir.x * 320, sunDir.y * 320, focus.z + sunDir.z * 320);

  // Live animated shimmering breeze ripples on 统计湖 water!
  for (const wm of state.waterMaterials) {
    if (wm.normalMap) {
      wm.normalMap.offset.x = (elapsed * 0.018) % 1;
      wm.normalMap.offset.y = (elapsed * 0.032) % 1;
    }
  }

  updateMinimapMarker();

  // Periodically update nearest landmark zone readout
  nearestZoneTimer += dt;
  if (nearestZoneTimer > 0.8 && state.data) {
    nearestZoneTimer = 0;
    const px = state.camMode === 'aerial' ? state.aerialTarget.x : state.pos.x;
    const pz = state.camMode === 'aerial' ? state.aerialTarget.z : state.pos.z;
    let best = null, bestD = 1e9;
    for (const lm of state.data.landmarks) {
      if (lm.birdseye) continue;
      const d = Math.hypot(lm.pos[0] - px, lm.pos[2] - pz);
      if (d < bestD) { bestD = d; best = lm; }
    }
    if (best && bestD < 260) {
      zoneIndicator.textContent = `📍 ${best.zone} · ${best.short}`;
    }
  }

  renderer.render(scene, camera);
}

// ============================================================================
// 12. Bootstrap
// ============================================================================
async function boot() {
  wireControls();
  applyMood('afternoon');

  const resp = await fetch('./data/campus_web_data.json');
  state.data = await resp.json();
  buildLandmarksAndMinimap();

  // Spawn right on 统计湖 promenade facing 逸夫图书馆 & I❤️TUFE!
  const spawn = state.data.landmarks[0];
  teleportToLandmark(spawn);
  infoCard.classList.add('hidden'); // Clean unobscured initial view!

  await Promise.all([
    loadCampusTier(state.tier),
    loadPlayerAssets(),
  ]);

  animate();
}

boot();
