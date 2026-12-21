const DEG_TO_RAD = Math.PI / 180;

/**
 * Shortest angular distance in degrees between two bearings (0..180).
 */
export const shortestBearingDelta = (a, b) => {
  const safeA = Number.isFinite(a) ? a : 0;
  const safeB = Number.isFinite(b) ? b : 0;
  const diff = ((((safeA - safeB + 180) % 360) + 360) % 360) - 180;
  return Math.abs(diff);
};

/**
 * Build a per-frame camera orientation transform that maps north-up hex-lattice
 * offsets (dx = East, dy = South) into live screen pixels.
 *
 * - In Mercator (or high-zoom Globe), this is an exact rigid 2D rotation by -bearing.
 * - In low-zoom Globe, it also constructs the camera's 3D (screenRight, screenDown)
 *   basis so each cluster's tangent-plane (East, South) offset aligns with local
 *   meridians under arbitrary bearing and latitude via exact SO(3) polar decomposition.
 */
export const createOffsetTransform = ({
  bearingDeg = 0,
  isLowZoomGlobe = false,
  centerLng = 0,
  centerLat = 0,
} = {}) => {
  const bearingRad = (Number.isFinite(bearingDeg) ? bearingDeg : 0) * DEG_TO_RAD;
  const cosB = Math.cos(bearingRad);
  const sinB = Math.sin(bearingRad);

  if (!isLowZoomGlobe) {
    return {
      isLowZoomGlobe: false,
      cosB,
      sinB,
      screenRight: null,
      screenDown: null,
    };
  }

  const cPhi = (Number.isFinite(centerLat) ? centerLat : 0) * DEG_TO_RAD;
  const cLam = (Number.isFinite(centerLng) ? centerLng : 0) * DEG_TO_RAD;
  const sinCLam = Math.sin(cLam);
  const cosCLam = Math.cos(cLam);
  const sinCPhi = Math.sin(cPhi);
  const cosCPhi = Math.cos(cPhi);

  // Center local East and local South (-North) unit vectors on the sphere.
  const ex0 = -sinCLam;
  const ey0 = cosCLam;
  const sx0 = sinCPhi * cosCLam;
  const sy0 = sinCPhi * sinCLam;
  const sz0 = -cosCPhi;

  // Rotate (East, South) by -bearing around centerVec to obtain 3D screen-right & screen-down.
  const screenRight = [
    ex0 * cosB + sx0 * sinB,
    ey0 * cosB + sy0 * sinB,
    sz0 * sinB,
  ];
  const screenDown = [
    -ex0 * sinB + sx0 * cosB,
    -ey0 * sinB + sy0 * cosB,
    sz0 * cosB,
  ];

  return {
    isLowZoomGlobe: true,
    cosB,
    sinB,
    screenRight,
    screenDown,
  };
};

/**
 * Transform a north-up hex-lattice offset (dx = East, dy = South) at anchorLngLat
 * into screen-space pixel offsets scaled isotropically by limbScale.
 */
export const transformNodeOffset = (
  dx,
  dy,
  anchorLngLat,
  offsetTransform,
  limbScale = 1
) => {
  const safeDx = dx ?? 0;
  const safeDy = dy ?? 0;
  if (safeDx === 0 && safeDy === 0) {
    return { dx: 0, dy: 0 };
  }
  if (!offsetTransform) {
    return { dx: safeDx * limbScale, dy: safeDy * limbScale };
  }

  if (!offsetTransform.isLowZoomGlobe || !anchorLngLat) {
    const { cosB, sinB } = offsetTransform;
    return {
      dx: (safeDx * cosB + safeDy * sinB) * limbScale,
      dy: (-safeDx * sinB + safeDy * cosB) * limbScale,
    };
  }

  const [lng, lat] = anchorLngLat;
  const phi = lat * DEG_TO_RAD;
  const lam = lng * DEG_TO_RAD;
  const sinLam = Math.sin(lam);
  const cosLam = Math.cos(lam);
  const sinPhi = Math.sin(phi);
  const cosPhi = Math.cos(phi);

  // Local East and local South (-North) at anchorLngLat.
  const ex = -sinLam;
  const ey = cosLam;
  const sx = sinPhi * cosLam;
  const sy = sinPhi * sinLam;
  const sz = -cosPhi;

  const R = offsetTransform.screenRight;
  const D = offsetTransform.screenDown;

  // 2x2 Jacobian J = [[e·R, s·R], [e·D, s·D]]; polar decomposition yields the
  // exact closest proper 2D rotation without anisotropic foreshortening.
  const a = ex * R[0] + ey * R[1];
  const b = sx * R[0] + sy * R[1] + sz * R[2];
  const c = ex * D[0] + ey * D[1];
  const d = sx * D[0] + sy * D[1] + sz * D[2];

  const sumDiag = a + d;
  const diffOff = c - b;
  const norm = Math.hypot(sumDiag, diffOff);
  if (norm <= 1e-6) {
    const { cosB, sinB } = offsetTransform;
    return {
      dx: (safeDx * cosB + safeDy * sinB) * limbScale,
      dy: (-safeDx * sinB + safeDy * cosB) * limbScale,
    };
  }

  const cosA = sumDiag / norm;
  const sinA = diffOff / norm;
  return {
    dx: (safeDx * cosA - safeDy * sinA) * limbScale,
    dy: (safeDx * sinA + safeDy * cosA) * limbScale,
  };
};
