import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';

// ============================================================================
// 1. Custom EXT_mesh_gpu_instancing Plugin (for instanced trees)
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
        if (meshObj.isMesh) primitives.push(meshObj);
        else meshObj.traverse((c) => { if (c.isMesh) primitives.push(c); });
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
// 2. Procedural Animated Atmospheric Cloud Sky Dome Shader
// ============================================================================
function createSkyDome() {
  const geo = new THREE.SphereGeometry(2600, 40, 24);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uZenithColor: { value: new THREE.Color('#2168c4') },
      uHorizonColor: { value: new THREE.Color('#bedcf5') },
      uGroundColor: { value: new THREE.Color('#6f826a') },
      uSunDir: { value: new THREE.Vector3(0.58, 0.48, 0.65).normalize() },
      uSunColor: { value: new THREE.Color('#fff5dc') },
      uCloudColor: { value: new THREE.Color('#ffffff') },
      uCloudOpacity: { value: 0.72 },
      uStarIntensity: { value: 0.0 },
    },
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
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

      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
      float noise(vec2 p) {
        vec2 i = floor(p); vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
                   mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
      }
      float fbm(vec2 p) {
        float v = 0.0; float a = 0.5;
        for (int i = 0; i < 5; i++) { v += a * noise(p); p *= 2.03; a *= 0.5; }
        return v;
      }

      void main() {
        vec3 dir = normalize(vWorldDir);
        float h = dir.y;
        vec3 col = h >= 0.0
          ? mix(uHorizonColor, uZenithColor, pow(clamp(h, 0.0, 1.0), 0.55))
          : mix(uHorizonColor, uGroundColor, clamp(-h * 3.5, 0.0, 1.0));

        float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
        col += uSunColor * pow(sunDot, 10.0) * 0.28;
        col += uSunColor * pow(sunDot, 420.0) * 1.35;

        if (h > 0.015 && uCloudOpacity > 0.01) {
          vec2 uv = dir.xz / (h + 0.14) * 1.45 + vec2(uTime * 0.008, uTime * 0.004);
          float c1 = fbm(uv);
          float c2 = fbm(uv * 2.1 - vec2(uTime * 0.012, 0.0));
          float cloud = smoothstep(0.46, 0.78, c1 * 0.72 + c2 * 0.28);
          float horizonFade = smoothstep(0.02, 0.24, h);
          vec3 cTint = mix(uCloudColor * 0.88, uCloudColor, clamp(sunDot * 0.7 + 0.35, 0.0, 1.0));
          col = mix(col, cTint, cloud * horizonFade * uCloudOpacity);
        }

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
// 3. Curated Gymnasium Viewpoints & Architectural Part Descriptions
// ============================================================================
// Coordinate convention (glTF export_yup=True from Blender):
//   web_x = bx (-45.43 .. +45.43 along building length)
//   web_y = bz (0.0 plaza ground, 4.20 podium deck, ~27.2 roof crown)
//   web_z = -by (+36.75 .. +52.35 is FRONT staircases & grass terraces; -36.75 .. -52.35 is REAR)

const VIEWPOINTS = [
  {
    id: 'front-hero',
    icon: '🏛️',
    name: '正门广场经典视角',
    tag: '主广场 · 1:1 实景对标',
    camMode: 'third',
    pos: [18.0, 0.0, 66.0],
    look: [2.0, 12.0, 18.0],
    desc: '正对综合体育馆「两本书」核心立面，一览 13 道倒角白肋、通透弧形蓝幕墙、三联入口门廊与三层 3D 草坡大台阶。',
  },
  {
    id: 'portals-deck',
    icon: '🚪',
    name: '三联门廊与高台平台',
    tag: '4.2m 台基 · 精修近景',
    camMode: 'first',
    pos: [0.0, 4.2, 41.2],
    look: [0.0, 7.2, 33.5],
    desc: '直接登上 4.2 米高花岗岩台基平台，居中近赏三联倒角石材门廊、深凹暗色吊顶内嵌暖色 LED 筒灯与拉丝不锈钢双拉手。',
  },
  {
    id: 'stairs-grass',
    icon: '🌿',
    name: '3D 实体草坡与大台阶',
    tag: '18 级挑沿踏步',
    camMode: 'third',
    pos: [11.2, 1.9, 45.2],
    look: [20.5, 3.0, 40.5],
    desc: '驻足中央大台阶中段，近赏 18 级带 3.5cm 挑沿倒角的花岗岩踏步、连续弯折不锈钢扶手，以及 3,360 簇顶点色 3D 实体草坪。',
  },
  {
    id: 'spine-cowl',
    icon: '📖',
    name: '东侧卷书端面与百叶',
    tag: '对标实拍 IMG_1902',
    camMode: 'third',
    pos: [63.0, 0.0, 49.0],
    look: [44.0, 14.5, 2.0],
    desc: '来到体育馆东侧广场，仰望 1.35 米厚重悬挑圆弧卷书端壳与沿内弧精准随形裁切的 28 道深浅韵律竖向百叶。',
  },
  {
    id: 'rear-promenade',
    icon: '🌳',
    name: '背面林荫与后广场',
    tag: '360° 环馆漫游',
    camMode: 'third',
    pos: [-28.0, 0.0, -64.0],
    look: [0.0, 11.0, -25.0],
    desc: '绕行至综合体育馆北侧广场，欣赏完整对称的后立面卷书弧壳、草坡台阶与分枝银杏/阔叶乔木。',
  },
  {
    id: 'aerial-3q',
    icon: '🚁',
    name: '建筑三四视角鸟瞰',
    tag: '上帝航拍全景',
    camMode: 'aerial',
    aerialTarget: [0, 8, 4],
    aerialDist: 122,
    aerialYaw: 0.68,
    aerialPitch: 0.42,
    desc: '切换至航拍上帝视角，360° 旋转缩放俯瞰整栋「两本书」卷书建筑体量、屋面拱脊与前后双侧大台阶布局。',
  },
];

const PART_INFO = {
  Gym_BookShell_Main: {
    zone: '主体建筑外壳',
    title: '卷书弧壳主体（铝塑板幕墙）',
    desc: '1:1 按 90.86m × 71.89m 真实尺度以闭合流形实体构筑，经分级倒角与加权法线处理，表面带有铝塑板金属珠光质感、物理分缝压条及 1.35m 厚重悬挑端壳。',
  },
  Gym_Arched_Ribs_Transoms: {
    zone: '核心立面结构',
    title: '13 道弧形结构白肋与暗铝横梃',
    desc: '13 道连续扫掠的闭合流形白肋横跨中庭曲面玻璃并施以 2.4cm 硬表面倒角，边缘在斜射日光下形成干净锐利的高光过渡。',
  },
  Gym_CurtainGlass_Main: {
    zone: '中庭采光幕墙',
    title: '曲面低反蓝玻璃与室内钢桁架',
    desc: '采用半透金属反射材质配环境天空反射贴图，透过蓝玻璃可隐约看见馆内真实建模的 7 道弧形钢屋架桁架与双层夹层楼板。',
  },
  Gym_Entrance_Portals: {
    zone: '入口门厅',
    title: '三联深凹石材门廊与暖光筒灯',
    desc: '一体焊接倒 U 型空心石材框套，内置深凹暗色吊顶、3 盏暖色 LED 筒灯、暗铝门框与拉丝 304 不锈钢竖向双拉手（夜景模式自动点亮门厅暖光）。',
  },
  Gym_Grand_Staircases: {
    zone: '礼仪入口台阶',
    title: '18 级挑沿花岗岩大台阶',
    desc: '每座大台阶采用连续一体焊接阶梯实体，每级踏步均含 3.5cm 挑沿倒角。你可以直接沿任意一座大台阶步行或骑行登上 4.2m 台基平台！',
  },
  Gym_Stair_Handrails: {
    zone: '台阶护栏',
    title: '拉丝 304 不锈钢连续扶手',
    desc: '单根连续弯折扫掠钢管配旋转体法兰底座，紧密锚固于花岗岩踏步之上，金属光泽随视角实时反射天光。',
  },
  Gym_3D_Grass_WebGL: {
    zone: '景观绿化',
    title: '三层阶梯 3D 实体草坡',
    desc: '共散布 3,360 簇带顶点色渐变（深绿草根 → 暖阳草尖）的立体草丛，彻底告别旧版平涂绿斜板，实时接收日光与乔木投影。',
  },
  Gym_Grass_Terraces: {
    zone: '景观绿化',
    title: '三层阶梯 3D 实体草坡',
    desc: '镶嵌于白色花岗岩挡土墙与侧帮石墙之间的三层斜坡草坪，上面覆盖 3,360 簇立体 3D 草丛。',
  },
  Gym_Spine_Louvers: {
    zone: '端面雕塑造型',
    title: '卷书端面随形竖向百叶',
    desc: '精准对标实拍照片 IMG_1902.JPG，28 道深浅交错的竖向“书页”百叶严格沿外侧卷书内弧线随形裁切，零缝隙契合圆弧端壳。',
  },
  Gym_Ground_Lobby: {
    zone: '首层架空大厅',
    title: '深退暗玻璃大厅与室内圆柱廊',
    desc: '相比上部卷书弧壳深退近 6 米，营造标志性的建筑悬浮阴影；透过落地幕墙可见内部圆柱结构与暖色顶棚灯带。',
  },
  Gym_Podium_Plinth: {
    zone: '建筑台基',
    title: '4.2m 花岗岩台基与阶梯挡土墙',
    desc: '花岗岩干挂台基底座与三层阶梯草坡挡土压顶石，全部通过 QA 零重面、零悬空校验。',
  },
};

// ============================================================================
// 4. Staircase & Podium Physics (Walk/Cycle right UP the 18 steps!)
// ============================================================================
const W_HALF = 45.43;
const H_HALF = 35.945;
const PODIUM_X = W_HALF + 0.80;      // 46.23
const PODIUM_Z = H_HALF + 0.80;      // 36.745
const APRON_END_Z = PODIUM_Z + 15.60; // 52.345
const BASE_H = 4.20;

const STAIR_X_ZONES = [
  [-W_HALF * 0.97, -W_HALF * 0.724],  // West outer (-44.07 .. -32.89)
  [-W_HALF * 0.286, W_HALF * 0.286],  // Grand central (-12.99 .. +12.99)
  [W_HALF * 0.724, W_HALF * 0.97],    // East outer (+32.89 .. +44.07)
];
const GRASS_X_ZONES = [
  [-W_HALF * 0.72, -W_HALF * 0.29],   // West 3-tier grass
  [W_HALF * 0.29, W_HALF * 0.72],     // East 3-tier grass
];

function inXZone(x, zones, pad = 0.0) {
  for (const [x0, x1] of zones) {
    if (x >= x0 - pad && x <= x1 + pad) return true;
  }
  return false;
}

function getGroundHeight(x, z) {
  const az = Math.abs(z);
  const ax = Math.abs(x);
  // On the 4.2m podium promenade deck
  if (ax <= PODIUM_X && az <= PODIUM_Z) {
    return BASE_H;
  }
  // On any of the 6 grand staircases (smooth slope from 0.0 at 52.345 -> 4.20 at 36.745!)
  if (az > PODIUM_Z && az <= APRON_END_Z && inXZone(x, STAIR_X_ZONES, 0.25)) {
    const t = Math.max(0, Math.min(1, (APRON_END_Z - az) / 15.60));
    return t * BASE_H;
  }
  // On the sloped grass terraces (in case player steps slightly onto curb edge)
  if (az > PODIUM_Z && az <= APRON_END_Z && inXZone(x, GRASS_X_ZONES, 0.1)) {
    const t = Math.max(0, Math.min(1, (APRON_END_Z - az) / 15.60));
    return t * BASE_H;
  }
  return 0.0;
}

function isBlockedPosition(x, z, currentY) {
  // World boundary (keep inside scenic plaza & trees)
  if (Math.abs(x) > 112 || Math.abs(z) > 105) return true;

  const ax = Math.abs(x);
  const az = Math.abs(z);

  // Inner solid ground lobby glass core (can walk right up to doors at |z| ~ 34.0..36.7!)
  if (ax < 41.0 && az < 30.2) return true;

  // Entrance portal piers (allow standing right in front of the glass doors at |z| >= 33.8!)
  if (az < 33.4 && ax < 16.2) return true;

  // Prevent walking horizontally through the vertical 4.2m granite podium cliff wall when on ground level!
  const targetH = getGroundHeight(x, z);
  if (targetH - currentY > 1.25) return true;

  // Gently keep player off the sloped grass terraces from ground level (encourage using the 3 grand staircases!)
  if (az > PODIUM_Z && az < APRON_END_Z && inXZone(x, GRASS_X_ZONES, -0.15) && currentY < 0.35 && targetH > 0.6) {
    return true;
  }

  return false;
}

// ============================================================================
// 5. Global State & DOM Refs
// ============================================================================
const isMobileDevice = window.innerWidth < 820 || /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const state = {
  mood: 'afternoon',
  camMode: 'third',       // 'first' | 'third' | 'aerial'
  moveMode: 'walk',       // 'walk' | 'bike'
  sceneRoot: null,
  playerGroup: null,
  studentMesh: null,
  bikeMesh: null,
  emissiveMats: [],
  portalLights: [],

  // Player kinematic state (starts at Front Hero Plaza facing the Rolled Books Gymnasium!)
  pos: new THREE.Vector3(18.0, 0.0, 66.0),
  yaw: 0.31,
  pitch: 0.14,
  camDist: 7.5,
  aerialTarget: new THREE.Vector3(0, 8, 4),
  aerialDist: 122,
  aerialYaw: 0.68,
  aerialPitch: 0.42,
  walkPhase: 0,
  currentSpeed: 0,

  keys: new Set(),
  joyX: 0,
  joyY: 0,
  isDragging: false,
  dragMoved: false,
  lastPointerX: 0,
  lastPointerY: 0,
  pinchDist: 0,
};

const wrap = document.getElementById('canvas-wrap');
const loadingOverlay = document.getElementById('loading-overlay');
const progressBar = document.getElementById('progress-bar');
const loadStatus = document.getElementById('load-status');
const loadPct = document.getElementById('load-pct');
const topBar = document.getElementById('top-bar');
const bottomHint = document.getElementById('bottom-hint');
const joyZone = document.getElementById('joystick-zone');
const zoneIndicator = document.getElementById('zone-indicator');
const infoCard = document.getElementById('info-card');
const infoZone = document.getElementById('info-zone');
const infoTitle = document.getElementById('info-title');
const infoDesc = document.getElementById('info-desc');
const landmarkDrawer = document.getElementById('landmark-drawer');
const landmarkList = document.getElementById('landmark-list');

// ============================================================================
// 6. Three.js Renderer, Scene, Lights & PMREM Sky Reflections
// ============================================================================
const renderer = new THREE.WebGLRenderer({ antialias: !isMobileDevice, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobileDevice ? 1.5 : 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.04;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
wrap.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2('#c6e0f5', 0.00055);

const camera = new THREE.PerspectiveCamera(54, window.innerWidth / window.innerHeight, 0.25, 3600);
const skyDome = createSkyDome();
scene.add(skyDome);

const hemiLight = new THREE.HemisphereLight('#bedeff', '#637352', 0.96);
scene.add(hemiLight);

// Tightly fitted 2048px Directional Sun Shadow frustum around the single Gymnasium -> RAZOR-SHARP real-time shadows!
const sunLight = new THREE.DirectionalLight('#fff4de', 2.65);
sunLight.castShadow = true;
const shadowRes = isMobileDevice ? 1024 : 2048;
sunLight.shadow.mapSize.set(shadowRes, shadowRes);
sunLight.shadow.camera.near = 10;
sunLight.shadow.camera.far = 360;
const shadowExtent = 88;
sunLight.shadow.camera.left = -shadowExtent;
sunLight.shadow.camera.right = shadowExtent;
sunLight.shadow.camera.top = shadowExtent;
sunLight.shadow.camera.bottom = -shadowExtent;
sunLight.shadow.bias = -0.00035;
sunLight.shadow.normalBias = 0.035;
scene.add(sunLight);
scene.add(sunLight.target);

// Warm architectural vestibule lights inside the 3 front & 3 rear hollow entrance portals!
for (const sideSgn of [1, -1]) {
  for (const px of [-11.63, 0.0, 11.63]) {
    const pl = new THREE.PointLight('#ffd28c', 4.0, 26, 1.6);
    pl.position.set(px, 7.65, sideSgn * 34.7);
    scene.add(pl);
    state.portalLights.push(pl);
  }
}

// Player night lantern / bike headlight
const playerLight = new THREE.PointLight('#ffd89b', 0, 32, 1.5);
scene.add(playerLight);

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

const MOOD_PRESETS = {
  afternoon: {
    zenith: '#1e66c4', horizon: '#c0dff7', ground: '#6d7f66',
    // Front-right afternoon sun (+X, +Y, +Z) illuminating main facade, ribs, portals & 3D grass!
    sunDir: new THREE.Vector3(0.58, 0.48, 0.65).normalize(),
    sunColor: '#fff5df', sunIntensity: 2.75,
    hemiSky: '#c6e2ff', hemiGround: '#6d7c5b', hemiIntensity: 1.02,
    cloudColor: '#ffffff', cloudOpacity: 0.72, stars: 0.0,
    fogColor: '#c9e2f5', fogDensity: 0.00050, exposure: 1.04,
    portalLight: 4.5, playerLight: 0, emissiveStrength: 1.6,
  },
  sunset: {
    zenith: '#2a467a', horizon: '#f5a562', ground: '#5e453b',
    sunDir: new THREE.Vector3(0.84, 0.20, 0.50).normalize(),
    sunColor: '#ff9d4a', sunIntensity: 2.45,
    hemiSky: '#f6bd96', hemiGround: '#4c4048', hemiIntensity: 0.85,
    cloudColor: '#ffd6aa', cloudOpacity: 0.66, stars: 0.08,
    fogColor: '#e2ae88', fogDensity: 0.00062, exposure: 1.05,
    portalLight: 18.0, playerLight: 6, emissiveStrength: 3.2,
  },
  night: {
    zenith: '#0a1630', horizon: '#1c335c', ground: '#121c2e',
    sunDir: new THREE.Vector3(-0.40, 0.58, 0.70).normalize(),
    sunColor: '#9ec2ff', sunIntensity: 0.88,
    hemiSky: '#4a72b5', hemiGround: '#242e40', hemiIntensity: 1.05,
    cloudColor: '#2a4470', cloudOpacity: 0.30, stars: 0.95,
    fogColor: '#162745', fogDensity: 0.00065, exposure: 1.24,
    portalLight: 36.0, playerLight: 22, emissiveStrength: 5.0,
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
  sunLight.position.copy(p.sunDir).multiplyScalar(170);
  sunLight.target.position.set(0, 6, 4);
  sunLight.target.updateMatrixWorld();

  hemiLight.color.set(p.hemiSky);
  hemiLight.groundColor.set(p.hemiGround);
  hemiLight.intensity = p.hemiIntensity;

  scene.fog.color.set(p.fogColor);
  scene.fog.density = p.fogDensity;
  renderer.toneMappingExposure = p.exposure;
  playerLight.intensity = p.playerLight;

  for (const pl of state.portalLights) pl.intensity = p.portalLight;
  for (const em of state.emissiveMats) em.emissiveIntensity = p.emissiveStrength;

  rebuildEnvMap();

  document.querySelectorAll('#mood-group .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mood === moodKey);
  });
}

// ============================================================================
// 7. Asset Loading (gym_v4.glb + shared player_assets.glb)
// ============================================================================
const dracoLoader = new DRACOLoader();
dracoLoader.setDecoderPath('../libs/draco/');
const gltfLoader = new GLTFLoader();
gltfLoader.setDRACOLoader(dracoLoader);
gltfLoader.register(createGpuInstancingPlugin());

function setProgress(pct, text) {
  progressBar.style.width = `${Math.min(100, Math.round(pct))}%`;
  loadPct.textContent = `${Math.min(100, Math.round(pct))}%`;
  if (text) loadStatus.textContent = text;
}

async function loadPlayerAssets() {
  try {
    const gltf = await gltfLoader.loadAsync('../models/player_assets.glb');
    const group = new THREE.Group();
    group.name = 'PlayerRig';
    gltf.scene.traverse((child) => {
      if (child.isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
    // Grab top-level group nodes (Bike & Student are multi-primitive groups in glTF!)
    for (const top of gltf.scene.children) {
      if (top.name.includes('Student')) state.studentMesh = top;
      if (top.name.includes('Bike')) state.bikeMesh = top;
    }
    group.add(gltf.scene);
    scene.add(group);
    state.playerGroup = group;
    updatePlayerModeVisuals();
  } catch (err) {
    console.warn('Player assets optional load error:', err);
  }
}

function updatePlayerModeVisuals() {
  if (!state.playerGroup) return;
  const showAvatar = state.camMode === 'third';
  state.playerGroup.visible = showAvatar;
  if (state.bikeMesh) state.bikeMesh.visible = state.moveMode === 'bike';
  if (state.studentMesh) {
    state.studentMesh.position.y = state.moveMode === 'bike' ? 0.34 : 0.0;
    state.studentMesh.rotation.x = state.moveMode === 'bike' ? 0.14 : 0.0;
  }
}

async function loadGymModel() {
  setProgress(12, '正在下载 V4 体育馆高精度模型 (1.3 MB)...');
  const gltf = await new Promise((resolve, reject) => {
    gltfLoader.load(
      './models/gym_v4.glb',
      resolve,
      (evt) => {
        if (evt.lengthComputable) {
          const pct = 12 + (evt.loaded / evt.total) * 74;
          setProgress(pct, `正在加载 V4 体育馆模型 (${(evt.loaded / 1048576).toFixed(2)} MB)...`);
        }
      },
      reject
    );
  });

  setProgress(90, '正在配置建筑材质、玻璃反射与实时阴影...');
  const root = gltf.scene;
  state.emissiveMats = [];

  root.traverse((obj) => {
    if (!obj.isMesh) return;
    const isGround = obj.name.includes('Plaza') || obj.name.includes('Outer_Campus');
    const isGlass = obj.name.includes('CurtainGlass') || obj.name.includes('Lobby');
    const isGrass = obj.name.includes('3D_Grass');

    obj.castShadow = !isGround && !isGrass;
    obj.receiveShadow = true;

    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (!m) continue;
      if (m.name === 'Clay_Curtain_Glass') {
        m.transparent = true;
        m.opacity = 0.78;
        m.roughness = 0.06;
        m.metalness = 0.56;
        m.envMapIntensity = 1.65;
        m.depthWrite = false;
      } else if (m.name === 'Clay_Shell_White') {
        m.envMapIntensity = 0.95;
      } else if (m.name === 'Clay_Stainless') {
        m.envMapIntensity = 1.5;
      } else if (m.name === 'Clay_Light_Emit') {
        state.emissiveMats.push(m);
      } else if (m.name === 'Mat_WebGL_3DGrass_VCol') {
        m.vertexColors = true;
        m.roughness = 0.72;
        m.side = THREE.DoubleSide;
      } else if (m.name === 'Mat_Tree_Leaf' || m.name === 'Mat_Tree_Ginkgo') {
        m.alphaTest = 0.42;
        m.side = THREE.DoubleSide;
      }
      m.needsUpdate = true;
    }

    if (isGlass) obj.renderOrder = 2;
  });

  scene.add(root);
  state.sceneRoot = root;
  setProgress(100, 'V4 综合体育馆加载完成！');
}

// ============================================================================
// 8. Viewpoint Teleport & UI Bindings
// ============================================================================
function teleportToViewpoint(vp) {
  if (vp.camMode === 'aerial') {
    setCamMode('aerial');
    state.aerialTarget.set(...vp.aerialTarget);
    state.aerialDist = vp.aerialDist;
    state.aerialYaw = vp.aerialYaw;
    state.aerialPitch = vp.aerialPitch;
  } else {
    setCamMode(vp.camMode || 'third');
    state.pos.set(...vp.pos);
    state.pos.y = getGroundHeight(state.pos.x, state.pos.z);
    const dx = vp.look[0] - vp.pos[0];
    const dy = vp.look[1] - (state.pos.y + 1.8);
    const dz = vp.look[2] - vp.pos[2];
    state.yaw = Math.atan2(-dx, -dz);
    state.pitch = Math.max(-0.45, Math.min(0.65, Math.atan2(dy, Math.hypot(dx, dz))));
  }
  zoneIndicator.textContent = `📍 ${vp.name} · ${vp.tag}`;
  landmarkDrawer.classList.add('closed');
}

function setCamMode(mode) {
  state.camMode = mode;
  document.querySelectorAll('#cam-group .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.cam === mode);
  });
  updatePlayerModeVisuals();
}

function setMoveMode(mode) {
  state.moveMode = mode;
  document.querySelectorAll('#move-group .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.move === mode);
  });
  updatePlayerModeVisuals();
}

function buildViewpointDrawer() {
  landmarkList.innerHTML = '';
  for (const vp of VIEWPOINTS) {
    const item = document.createElement('div');
    item.className = 'landmark-item';
    item.setAttribute('role', 'button');
    item.setAttribute('tabindex', '0');
    item.innerHTML = `
      <div class="lm-name">${vp.icon} ${vp.name}</div>
      <div class="lm-zone">${vp.tag}</div>
      <div class="lm-desc">${vp.desc}</div>
    `;
    item.addEventListener('click', () => teleportToViewpoint(vp));
    landmarkList.appendChild(item);
  }
}

// Button listeners
document.querySelectorAll('#mood-group .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => applyMood(btn.dataset.mood));
});
document.querySelectorAll('#cam-group .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => setCamMode(btn.dataset.cam));
});
document.querySelectorAll('#move-group .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => setMoveMode(btn.dataset.move));
});
document.getElementById('btn-landmarks').addEventListener('click', () => {
  landmarkDrawer.classList.toggle('closed');
});
document.getElementById('btn-close-drawer').addEventListener('click', () => {
  landmarkDrawer.classList.add('closed');
});
document.getElementById('info-close').addEventListener('click', () => {
  infoCard.classList.add('hidden');
});
const helpModal = document.getElementById('help-modal');
document.getElementById('btn-help').addEventListener('click', () => helpModal.classList.remove('hidden'));
document.getElementById('help-close').addEventListener('click', () => helpModal.classList.add('hidden'));
helpModal.addEventListener('click', (e) => { if (e.target === helpModal) helpModal.classList.add('hidden'); });

// ============================================================================
// 9. Keyboard, Mouse, Touch & Raycast Clicking Controls
// ============================================================================
window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
  state.keys.add(e.code);
});
window.addEventListener('keyup', (e) => state.keys.delete(e.code));

const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();

function handleSceneClick(clientX, clientY) {
  if (!state.sceneRoot) return;
  const rect = renderer.domElement.getBoundingClientRect();
  pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointerNDC, camera);
  const hits = raycaster.intersectObject(state.sceneRoot, true);
  for (const h of hits) {
    let obj = h.object;
    while (obj) {
      for (const key of Object.keys(PART_INFO)) {
        if (obj.name && obj.name.startsWith(key)) {
          const info = PART_INFO[key];
          infoZone.textContent = info.zone;
          infoTitle.textContent = info.title;
          infoDesc.textContent = info.desc;
          infoCard.classList.remove('hidden');
          return;
        }
      }
      obj = obj.parent;
    }
  }
}

renderer.domElement.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  state.isDragging = true;
  state.dragMoved = false;
  state.lastPointerX = e.clientX;
  state.lastPointerY = e.clientY;
});

window.addEventListener('pointermove', (e) => {
  if (!state.isDragging) return;
  const dx = e.clientX - state.lastPointerX;
  const dy = e.clientY - state.lastPointerY;
  if (Math.hypot(dx, dy) > 4) state.dragMoved = true;
  state.lastPointerX = e.clientX;
  state.lastPointerY = e.clientY;

  const sens = 0.0048;
  if (state.camMode === 'aerial') {
    state.aerialYaw -= dx * sens;
    state.aerialPitch = Math.max(0.12, Math.min(1.42, state.aerialPitch + dy * sens));
  } else {
    state.yaw -= dx * sens;
    state.pitch = Math.max(-0.55, Math.min(0.82, state.pitch - dy * sens));
  }
});

window.addEventListener('pointerup', (e) => {
  if (state.isDragging && !state.dragMoved && e.target === renderer.domElement) {
    handleSceneClick(e.clientX, e.clientY);
  }
  state.isDragging = false;
});

renderer.domElement.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (state.camMode === 'aerial') {
    state.aerialDist = Math.max(32, Math.min(240, state.aerialDist * (1 + e.deltaY * 0.001)));
  } else if (state.camMode === 'third') {
    state.camDist = Math.max(3.2, Math.min(22.0, state.camDist + e.deltaY * 0.008));
  }
}, { passive: false });

// Touch pinch-zoom
renderer.domElement.addEventListener('touchmove', (e) => {
  if (e.touches.length === 2) {
    const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
    if (state.pinchDist > 0) {
      const delta = state.pinchDist - d;
      if (state.camMode === 'aerial') state.aerialDist = Math.max(32, Math.min(240, state.aerialDist + delta * 0.35));
      else state.camDist = Math.max(3.2, Math.min(22.0, state.camDist + delta * 0.04));
    }
    state.pinchDist = d;
  }
}, { passive: true });
renderer.domElement.addEventListener('touchend', () => { state.pinchDist = 0; });

// Mobile Virtual Joystick
const joyBase = document.getElementById('joystick-base');
const joyKnob = document.getElementById('joystick-knob');
let joyActiveId = null;
function updateJoy(clientX, clientY) {
  const r = joyBase.getBoundingClientRect();
  const cx = r.left + r.width * 0.5;
  const cy = r.top + r.height * 0.5;
  const maxR = r.width * 0.38;
  let dx = clientX - cx;
  let dy = clientY - cy;
  const len = Math.hypot(dx, dy);
  if (len > maxR) { dx = (dx / len) * maxR; dy = (dy / len) * maxR; }
  joyKnob.style.transform = `translate(${dx}px, ${dy}px)`;
  state.joyX = dx / maxR;
  state.joyY = -dy / maxR;
}
joyBase.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  joyActiveId = e.pointerId;
  joyBase.setPointerCapture(e.pointerId);
  updateJoy(e.clientX, e.clientY);
});
joyBase.addEventListener('pointermove', (e) => {
  if (e.pointerId === joyActiveId) updateJoy(e.clientX, e.clientY);
});
joyBase.addEventListener('pointerup', (e) => {
  if (e.pointerId === joyActiveId) {
    joyActiveId = null;
    joyKnob.style.transform = 'translate(0px, 0px)';
    state.joyX = 0;
    state.joyY = 0;
  }
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ============================================================================
// 10. Real-Time Update Loop (Smooth Staircase Elevation + Animation)
// ============================================================================
const clock = new THREE.Clock();

function updateZoneLabel() {
  const y = state.pos.y;
  const ax = Math.abs(state.pos.x);
  const az = Math.abs(state.pos.z);
  if (state.camMode === 'aerial') {
    zoneIndicator.textContent = '🚁 上帝航拍 · 360° 俯瞰「两本书」';
  } else if (y > 3.6) {
    zoneIndicator.textContent = '🚪 4.2m 高台平台 · 三联入口门廊';
  } else if (y > 0.35) {
    zoneIndicator.textContent = '🪜 18 级花岗岩大台阶 · 正在登台';
  } else if (ax > 44) {
    zoneIndicator.textContent = '📖 卷书端面广场 · 随形百叶立面';
  } else if (state.pos.z > 36) {
    zoneIndicator.textContent = '🏛️ 综合体育馆正门广场 · 可沿大台阶登台';
  } else {
    zoneIndicator.textContent = '🌳 综合体育馆北侧林荫广场';
  }
}

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  const elapsed = clock.getElapsedTime();

  skyDome.material.uniforms.uTime.value = elapsed;

  // Compute movement input vector
  let fwd = state.joyY;
  let right = state.joyX;
  if (state.keys.has('KeyW') || state.keys.has('ArrowUp')) fwd += 1;
  if (state.keys.has('KeyS') || state.keys.has('ArrowDown')) fwd -= 1;
  if (state.keys.has('KeyD') || state.keys.has('ArrowRight')) right += 1;
  if (state.keys.has('KeyA') || state.keys.has('ArrowLeft')) right -= 1;
  const boost = (state.keys.has('ShiftLeft') || state.keys.has('ShiftRight')) ? 1.85 : 1.0;

  if (state.camMode === 'aerial') {
    const panSpeed = 36 * boost * dt;
    const fx = -Math.sin(state.aerialYaw);
    const fz = -Math.cos(state.aerialYaw);
    const rx = Math.cos(state.aerialYaw);
    const rz = -Math.sin(state.aerialYaw);
    state.aerialTarget.x += (fx * fwd + rx * right) * panSpeed;
    state.aerialTarget.z += (fz * fwd + rz * right) * panSpeed;
    if (state.keys.has('KeyQ') || state.keys.has('Space')) state.aerialDist = Math.min(240, state.aerialDist + 32 * dt);
    if (state.keys.has('KeyE') || state.keys.has('KeyC')) state.aerialDist = Math.max(32, state.aerialDist - 32 * dt);
    state.aerialTarget.x = Math.max(-90, Math.min(90, state.aerialTarget.x));
    state.aerialTarget.z = Math.max(-90, Math.min(90, state.aerialTarget.z));

    const horiz = Math.cos(state.aerialPitch) * state.aerialDist;
    const cy = Math.sin(state.aerialPitch) * state.aerialDist;
    camera.position.set(
      state.aerialTarget.x + Math.sin(state.aerialYaw) * horiz,
      state.aerialTarget.y + cy,
      state.aerialTarget.z + Math.cos(state.aerialYaw) * horiz
    );
    camera.lookAt(state.aerialTarget);
  } else {
    const baseSpeed = (state.moveMode === 'bike' ? 12.5 : 6.2) * boost;
    const len = Math.hypot(fwd, right);
    if (len > 0.02) {
      const nf = fwd / Math.max(1, len);
      const nr = right / Math.max(1, len);
      const sinY = Math.sin(state.yaw);
      const cosY = Math.cos(state.yaw);
      const vx = (-sinY * nf + cosY * nr) * baseSpeed * dt;
      const vz = (-cosY * nf - sinY * nr) * baseSpeed * dt;

      const nx = state.pos.x + vx;
      const nz = state.pos.z + vz;
      if (!isBlockedPosition(nx, nz, state.pos.y)) {
        state.pos.x = nx;
        state.pos.z = nz;
      } else if (!isBlockedPosition(nx, state.pos.z, state.pos.y)) {
        state.pos.x = nx;
      } else if (!isBlockedPosition(state.pos.x, nz, state.pos.y)) {
        state.pos.z = nz;
      }
      state.walkPhase += dt * (state.moveMode === 'bike' ? 12 : 9.5) * boost;
      state.currentSpeed = baseSpeed;
    } else {
      state.currentSpeed *= 0.85;
    }

    // Smooth vertical climb on staircases & podium deck!
    const targetY = getGroundHeight(state.pos.x, state.pos.z);
    state.pos.y += (targetY - state.pos.y) * Math.min(1, dt * 14);

    if (state.playerGroup) {
      const bob = state.currentSpeed > 0.4 ? Math.abs(Math.sin(state.walkPhase)) * (state.moveMode === 'bike' ? 0.03 : 0.07) : 0;
      state.playerGroup.position.set(state.pos.x, state.pos.y + bob, state.pos.z);
      state.playerGroup.rotation.y = state.yaw + Math.PI;
    }

    playerLight.position.set(state.pos.x, state.pos.y + 2.4, state.pos.z);

    if (state.camMode === 'first') {
      const eyeY = state.pos.y + (state.moveMode === 'bike' ? 1.85 : 1.72);
      camera.position.set(state.pos.x, eyeY, state.pos.z);
      const lookX = state.pos.x - Math.sin(state.yaw) * Math.cos(state.pitch) * 10;
      const lookY = eyeY + Math.sin(state.pitch) * 10;
      const lookZ = state.pos.z - Math.cos(state.yaw) * Math.cos(state.pitch) * 10;
      camera.lookAt(lookX, lookY, lookZ);
    } else {
      const targetYCam = state.pos.y + 2.05;
      const camX = state.pos.x + Math.sin(state.yaw) * Math.cos(state.pitch) * state.camDist;
      const camY = Math.max(state.pos.y + 0.65, targetYCam + Math.sin(-state.pitch) * state.camDist + 1.4);
      const camZ = state.pos.z + Math.cos(state.yaw) * Math.cos(state.pitch) * state.camDist;
      camera.position.set(camX, camY, camZ);
      camera.lookAt(state.pos.x, targetYCam + Math.sin(state.pitch) * 4.5, state.pos.z);
    }
  }

  if (Math.floor(elapsed * 4) !== Math.floor((elapsed - dt) * 4)) {
    updateZoneLabel();
  }

  renderer.render(scene, camera);
}

// ============================================================================
// 11. Boot Sequence
// ============================================================================
async function boot() {
  buildViewpointDrawer();
  applyMood('afternoon');

  await Promise.all([loadGymModel(), loadPlayerAssets()]);

  // Position player nicely at Front Hero Plaza looking straight at the Rolled Books Gymnasium!
  teleportToViewpoint(VIEWPOINTS[0]);
  updatePlayerModeVisuals();

  setTimeout(() => {
    loadingOverlay.classList.add('fade-out');
    topBar.classList.remove('hidden');
    bottomHint.classList.remove('hidden');
    if (isMobileDevice) joyZone.classList.remove('hidden');
    setTimeout(() => { loadingOverlay.style.display = 'none'; }, 500);
  }, 250);

  animate();
}

boot().catch((err) => {
  console.error(err);
  loadStatus.textContent = `加载出错：${err.message}`;
});
