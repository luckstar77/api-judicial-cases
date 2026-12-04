import { PolygonVO, PositionVO } from '../database/repositories/interfaces/geo-hazard.interface';
import { computeBoundingBox, distanceToLineMeters, isInsideBoundingBox, isPointInPolygon } from './geometry.util';

describe('geometry.util', () => {
  const square: PositionVO[] = [
    [121.0, 24.0],
    [121.1, 24.0],
    [121.1, 24.1],
    [121.0, 24.1],
    [121.0, 24.0],
  ];
  const hole: PositionVO[] = [
    [121.04, 24.04],
    [121.06, 24.04],
    [121.06, 24.06],
    [121.04, 24.06],
    [121.04, 24.04],
  ];

  describe('computeBoundingBox / isInsideBoundingBox', () => {
    it('should cover every position', () => {
      const box = computeBoundingBox(square);

      expect(box).toEqual({ minLng: 121.0, minLat: 24.0, maxLng: 121.1, maxLat: 24.1 });
      expect(isInsideBoundingBox([121.05, 24.05], box)).toBe(true);
      expect(isInsideBoundingBox([121.2, 24.05], box)).toBe(false);
      expect(isInsideBoundingBox([121.05, 23.9], box)).toBe(false);
    });
  });

  describe('isPointInPolygon', () => {
    it('should tell inside from outside', () => {
      const polygon: PolygonVO = [square];

      expect(isPointInPolygon([121.05, 24.05], polygon)).toBe(true);
      expect(isPointInPolygon([121.15, 24.05], polygon)).toBe(false);
      expect(isPointInPolygon([121.05, 24.15], polygon)).toBe(false);
    });

    it('should treat holes as outside', () => {
      const polygon: PolygonVO = [square, hole];

      expect(isPointInPolygon([121.05, 24.05], polygon)).toBe(false);
      expect(isPointInPolygon([121.02, 24.02], polygon)).toBe(true);
    });

    it('should handle concave polygons', () => {
      // 開口朝東的 C 形
      const concave: PolygonVO = [
        [
          [0, 0],
          [3, 0],
          [3, 1],
          [1, 1],
          [1, 2],
          [3, 2],
          [3, 3],
          [0, 3],
          [0, 0],
        ],
      ];

      expect(isPointInPolygon([0.5, 1.5], concave)).toBe(true);
      expect(isPointInPolygon([2, 1.5], concave)).toBe(false);
      expect(isPointInPolygon([2, 2.5], concave)).toBe(true);
    });

    it('should accept rings that do not repeat the first position', () => {
      const open: PolygonVO = [square.slice(0, -1)];

      expect(isPointInPolygon([121.05, 24.05], open)).toBe(true);
      expect(isPointInPolygon([121.15, 24.05], open)).toBe(false);
    });

    it('should return false for a polygon without rings', () => {
      expect(isPointInPolygon([121.05, 24.05], [])).toBe(false);
    });
  });

  describe('distanceToLineMeters', () => {
    const eastWestLine: PositionVO[] = [
      [121.0, 24.0],
      [121.1, 24.0],
    ];

    it('should measure the perpendicular distance to a segment', () => {
      // 緯度 0.001 度約 111.2 公尺
      expect(distanceToLineMeters([121.05, 24.001], eastWestLine)).toBeCloseTo(111.2, 0);
    });

    it('should scale longitude by latitude', () => {
      const northSouthLine: PositionVO[] = [
        [121.0, 24.0],
        [121.0, 24.1],
      ];

      // 北緯 24 度時經度 0.001 度約 101.6 公尺
      expect(distanceToLineMeters([121.001, 24.05], northSouthLine)).toBeCloseTo(101.6, 0);
    });

    it('should measure to the nearest end when the point is beyond the segment', () => {
      expect(distanceToLineMeters([121.1, 24.001], eastWestLine)).toBeCloseTo(111.2, 0);
      expect(distanceToLineMeters([121.101, 24.0], eastWestLine)).toBeCloseTo(101.6, 0);
    });

    it('should return zero for a point on the line', () => {
      expect(distanceToLineMeters([121.05, 24.0], eastWestLine)).toBeCloseTo(0, 3);
    });

    it('should use the closest segment of a polyline', () => {
      const polyline: PositionVO[] = [
        [121.0, 24.0],
        [121.1, 24.0],
        [121.1, 24.1],
      ];

      expect(distanceToLineMeters([121.099, 24.05], polyline)).toBeCloseTo(101.6, 0);
    });

    it('should measure to the only position of a degenerate line', () => {
      expect(distanceToLineMeters([121.0, 24.001], [[121.0, 24.0]])).toBeCloseTo(111.2, 0);
    });

    it('should return Infinity for an empty line', () => {
      expect(distanceToLineMeters([121.0, 24.0], [])).toBe(Infinity);
    });
  });
});
