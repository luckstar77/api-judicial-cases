import { isLiquefactionTileHost, isOfficialSourceUrl } from './official-source.util';

describe('official-source.util', () => {
  describe('isOfficialSourceUrl', () => {
    it.each([
      ['the liquefaction map host', 'https://gis.liquid.net.tw/arcgis/rest/services/Soil/MapServer'],
      ['the geology cloud host', 'https://www.geologycloud.tw/data/fault.json'],
      ['a subdomain of the survey', 'https://liquefaction.gsmma.gov.tw/'],
      ['an upper-case host, which is the same host', 'https://GIS.LIQUID.NET.TW/arcgis/rest/services/Soil/MapServer'],
      ['the default port written out', 'https://gis.liquid.net.tw:443/arcgis/rest/services/Soil/MapServer'],
    ])('should accept %s', (_name, href) => {
      // Act
      const result = isOfficialSourceUrl(new URL(href));

      // Assert
      expect(result).toBe(true);
    });

    it.each([
      ['plain http', 'http://gis.liquid.net.tw/arcgis/rest/services/Soil/MapServer'],
      ['another port', 'https://gis.liquid.net.tw:8443/arcgis/rest/services/Soil/MapServer'],
      ['a user name', 'https://admin@gis.liquid.net.tw/arcgis/rest/services/Soil/MapServer'],
      ['a user name and password', 'https://admin:secret@gis.liquid.net.tw/arcgis/rest/services/Soil/MapServer'],
      ['the official host used as a user name', 'https://gis.liquid.net.tw@evil.example/arcgis/rest/services/Soil/MapServer'],
      ['a trailing dot', 'https://gis.liquid.net.tw./arcgis/rest/services/Soil/MapServer'],
      ['the official host as a subdomain of another site', 'https://gis.liquid.net.tw.evil.example/arcgis/rest/services/Soil/MapServer'],
      ['a host that merely ends with the same letters', 'https://evilgis.liquid.net.tw/arcgis/rest/services/Soil/MapServer'],
      ['a host that merely ends with the survey domain letters', 'https://evilgsmma.gov.tw/'],
      ['a look-alike internationalised host', 'https://gis.lіquid.net.tw/arcgis/rest/services/Soil/MapServer'],
      ['an unrelated host', 'https://example.com/arcgis/rest/services/Soil/MapServer'],
    ])('should reject %s', (_name, href) => {
      // Act
      const result = isOfficialSourceUrl(new URL(href));

      // Assert
      expect(result).toBe(false);
    });
  });

  describe('isLiquefactionTileHost', () => {
    it.each([
      ['the tile host', 'https://gis.liquid.net.tw/arcgis/rest/services/Soil/MapServer', true],
      ['the tile host in upper case', 'https://GIS.LIQUID.NET.TW/arcgis/rest/services/Soil/MapServer', true],
      ['another official host that serves no tiles', 'https://www.geologycloud.tw/arcgis/rest/services/Soil/MapServer', false],
      ['a subdomain of the survey', 'https://liquefaction.gsmma.gov.tw/arcgis/rest/services/Soil/MapServer', false],
      ['the tile host with a trailing dot', 'https://gis.liquid.net.tw./arcgis/rest/services/Soil/MapServer', false],
      ['the tile host as a subdomain of another site', 'https://gis.liquid.net.tw.evil.example/arcgis/rest/services/Soil/MapServer', false],
      ['a look-alike internationalised host', 'https://gis.lіquid.net.tw/arcgis/rest/services/Soil/MapServer', false],
    ])('should answer for %s', (_name, href, expected) => {
      // Act
      const result = isLiquefactionTileHost(new URL(href));

      // Assert
      expect(result).toBe(expected);
    });
  });
});
