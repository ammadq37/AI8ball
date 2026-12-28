/**
 * Unit quaternion helpers: [w, x, y, z]
 * Used to integrate world-frame angular velocity cleanly with zero gimbal lock.
 */

export function quatIdentity() {
  return [1, 0, 0, 0];
}

export function quatNormalize(q) {
  const w = q[0];
  const x = q[1];
  const y = q[2];
  const z = q[3];
  const len = Math.hypot(w, x, y, z);
  if (len < 1e-12) return [1, 0, 0, 0];
  const inv = 1 / len;
  return [w * inv, x * inv, y * inv, z * inv];
}

export function quatMultiply(a, b) {
  const aw = a[0], ax = a[1], ay = a[2], az = a[3];
  const bw = b[0], bx = b[1], by = b[2], bz = b[3];
  return [
    aw * bw - ax * bx - ay * by - az * bz,
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw
  ];
}

/**
 * Rotate vector v (local/body space) into world space using unit quaternion q.
 */
export function quatRotateVec3(q, vx, vy, vz) {
  const qw = q[0], qx = q[1], qy = q[2], qz = q[3];
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx)
  ];
}

/**
 * Rotate world-space vector v into local/body space using conjugate(q).
 */
export function quatInverseRotateVec3(q, vx, vy, vz) {
  const qw = q[0], qx = -q[1], qy = -q[2], qz = -q[3];
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx)
  ];
}

/**
 * World-frame angular velocity integration via left multiplication: q' = dq * q.
 */
export function integrateAngularVelocity(q, wx, wy, wz, dt) {
  const omega = Math.hypot(wx, wy, wz);
  if (omega < 1e-9 || dt <= 0) return q;
  const halfAngle = 0.5 * omega * dt;
  const s = Math.sin(halfAngle) / omega;
  const dw = Math.cos(halfAngle);
  const dx = wx * s;
  const dy = wy * s;
  const dz = wz * s;
  const qw = q[0], qx = q[1], qy = q[2], qz = q[3];
  const nw = dw * qw - dx * qx - dy * qy - dz * qz;
  const nx = dw * qx + dx * qw + dy * qz - dz * qy;
  const ny = dw * qy - dx * qz + dy * qw + dz * qx;
  const nz = dw * qz + dx * qy - dy * qx + dz * qw;
  const inv = 1 / Math.hypot(nw, nx, ny, nz);
  return [nw * inv, nx * inv, ny * inv, nz * inv];
}
