import { LineVO, PolygonVO, PositionVO } from '../database/repositories/interfaces/geo-hazard.interface';

export interface BoundingBox {
  minLng: number;
  minLat: number;
  maxLng: number;
  maxLat: number;
}

/** 地球平均半徑（IUGG） */
const EARTH_RADIUS_METERS = 6_371_008.8;
const DEGREES_TO_RADIANS = Math.PI / 180;

interface PlanarPoint {
  x: number;
  y: number;
}

export function computeBoundingBox(positions: PositionVO[]): BoundingBox {
  const box: BoundingBox = { minLng: Infinity, minLat: Infinity, maxLng: -Infinity, maxLat: -Infinity };
  for (const [lng, lat] of positions) {
    box.minLng = Math.min(box.minLng, lng);
    box.minLat = Math.min(box.minLat, lat);
    box.maxLng = Math.max(box.maxLng, lng);
    box.maxLat = Math.max(box.maxLat, lat);
  }
  return box;
}

export function isInsideBoundingBox([lng, lat]: PositionVO, box: BoundingBox): boolean {
  return lng >= box.minLng && lng <= box.maxLng && lat >= box.minLat && lat <= box.maxLat;
}

/** 射線法：從點往東的射線與環相交奇數次即在環內；首尾是否重複同一點都可以 */
function isPointInRing([lng, lat]: PositionVO, ring: PositionVO[]): boolean {
  let isInside = false;
  for (let current = 0, previous = ring.length - 1; current < ring.length; previous = current, current += 1) {
    const [currentLng, currentLat] = ring[current];
    const [previousLng, previousLat] = ring[previous];
    const isStraddling = currentLat > lat !== previousLat > lat;
    if (!isStraddling) continue;
    const crossingLng = currentLng + ((lat - currentLat) / (previousLat - currentLat)) * (previousLng - currentLng);
    if (lng < crossingLng) isInside = !isInside;
  }
  return isInside;
}

/** 在外環內且不在任何洞內 */
export function isPointInPolygon(point: PositionVO, polygon: PolygonVO): boolean {
  const [outerRing, ...holes] = polygon;
  if (!outerRing || !isPointInRing(point, outerRing)) return false;
  return !holes.some((hole) => isPointInRing(point, hole));
}

/** 以查詢點為原點的等距圓柱投影；臺灣範圍內數十公里的距離誤差遠小於圖資本身的精度 */
function toPlanar([lng, lat]: PositionVO, [originLng, originLat]: PositionVO): PlanarPoint {
  return {
    x: (lng - originLng) * DEGREES_TO_RADIANS * Math.cos(originLat * DEGREES_TO_RADIANS) * EARTH_RADIUS_METERS,
    y: (lat - originLat) * DEGREES_TO_RADIANS * EARTH_RADIUS_METERS,
  };
}

/** 原點到線段 start–end 的最短距離 */
function distanceFromOriginToSegment(start: PlanarPoint, end: PlanarPoint): number {
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const lengthSquared = deltaX * deltaX + deltaY * deltaY;
  if (lengthSquared === 0) return Math.hypot(start.x, start.y);
  const projection = Math.min(1, Math.max(0, -(start.x * deltaX + start.y * deltaY) / lengthSquared));
  return Math.hypot(start.x + projection * deltaX, start.y + projection * deltaY);
}

/** 點到折線的最短距離（公尺） */
export function distanceToLineMeters(point: PositionVO, line: LineVO): number {
  if (line.length === 0) return Infinity;
  const planar = line.map((position) => toPlanar(position, point));
  if (planar.length === 1) return Math.hypot(planar[0].x, planar[0].y);

  let shortest = Infinity;
  for (let index = 1; index < planar.length; index += 1) {
    shortest = Math.min(shortest, distanceFromOriginToSegment(planar[index - 1], planar[index]));
  }
  return shortest;
}
