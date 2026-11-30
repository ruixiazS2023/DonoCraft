// Shared editable camera intent; no model calls or generation guarantees.
const cameraMovements = [
  { id: 'static', name: '固定镜头', en: 'Static', prompt: '固定机位，保持构图稳定，展现主体动作。', english: 'Locked camera, stable framing, showing the subject’s action.', path: 'M30 20h20v20H30z' },
  { id: 'dolly_in', name: '缓慢推进', en: 'Dolly in', prompt: '摄像机缓慢向主体推进，逐渐突出主体细节。', english: 'Slowly dolly toward the subject, revealing finer details.', path: 'M15 30h48m-8-8 8 8-8 8' },
  { id: 'dolly_out', name: '缓慢拉远', en: 'Dolly out', prompt: '摄像机缓慢远离主体，逐渐展现周围环境。', english: 'Slowly dolly away from the subject, revealing the surroundings.', path: 'M65 30H17m8-8-8 8 8 8' },
  { id: 'pan_right', name: '水平摇镜', en: 'Pan', prompt: '机位保持固定，镜头缓慢从左向右转动，展现横向空间。', english: 'Keep the camera position fixed and slowly pan left to right across the scene.', path: 'M15 40Q40 0 65 40m-14-5 14 5-2-14' },
  { id: 'tilt_up', name: '向上摇镜', en: 'Tilt up', prompt: '机位保持固定，镜头缓慢向上转动，展现主体的高度。', english: 'Keep the camera position fixed and slowly tilt upward to reveal the subject’s height.', path: 'M40 48V12m-8 8 8-8 8 8' },
  { id: 'truck_right', name: '横向移动', en: 'Truck', prompt: '摄像机平稳向右移动，保持朝向主体，展现前景与背景的视差。', english: 'Move the camera smoothly to the right, keeping it aimed at the subject and revealing parallax.', path: 'M12 40h56m-8-8 8 8-8 8M24 15h32' },
  { id: 'tracking', name: '跟随主体', en: 'Tracking', prompt: '摄像机平稳跟随主体移动，保持主体在画面中的位置。', english: 'Smoothly track the moving subject, keeping it consistently framed.', path: 'M12 40h50m-8-8 8 8-8 8M50 15h16v10H50z' },
  { id: 'orbit', name: '环绕主体', en: 'Orbit', prompt: '摄像机缓慢绕主体环绕拍摄，保持主体居中，展现不同侧面。', english: 'Slowly orbit the subject, keeping it centered while revealing different sides.', path: 'M62 30a22 16 0 1 1-8-12m0-10v10h12' },
];
module.exports = { cameraMovements };
