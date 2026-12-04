import { Controller, Get, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiException } from '../common/api/api.exception';
import { ErrorCodes } from '../common/api/error-codes';
import { ApiSuccessResponse, success } from '../common/api/response';
import {
  ActiveFaultsQuery,
  ActiveFaultsResponse,
  ActiveFaultTraceListResponse,
  GeoHazardDatasetListResponse,
  GeoPointQuery,
  LiquefactionResponse,
} from './dtos/geo-hazard.dto';
import { GeoHazardDataUnavailableError, GeoHazardService } from './geo-hazard.service';

export function translateGeoHazardError(error: unknown): unknown {
  if (error instanceof GeoHazardDataUnavailableError) return new ApiException(ErrorCodes.NOT_FOUND, error.message);
  return error;
}

@ApiTags('geo_hazards')
@Controller('geo_hazards')
export class GeoHazardController {
  constructor(private readonly geoHazardService: GeoHazardService) {}

  @Get('liquefaction')
  @ApiOperation({ summary: '查詢座標所在的土壤液化潛勢等級' })
  @ApiOkResponse({ type: LiquefactionResponse })
  async getLiquefaction(@Query() query: GeoPointQuery): Promise<ApiSuccessResponse<LiquefactionResponse>> {
    try {
      return success(await this.geoHazardService.lookupLiquefaction(query.lat, query.lng));
    } catch (error) {
      throw translateGeoHazardError(error);
    }
  }

  @Get('active_faults')
  @ApiOperation({ summary: '查詢座標最近的活動斷層與半徑內的活動斷層' })
  @ApiOkResponse({ type: ActiveFaultsResponse })
  async getActiveFaults(@Query() query: ActiveFaultsQuery): Promise<ApiSuccessResponse<ActiveFaultsResponse>> {
    try {
      return success(await this.geoHazardService.lookupActiveFaults(query.lat, query.lng, query.radiusKm));
    } catch (error) {
      throw translateGeoHazardError(error);
    }
  }

  @Get('active_fault_traces')
  @ApiOperation({ summary: '全部活動斷層跡（給地圖畫線用）' })
  @ApiOkResponse({ type: ActiveFaultTraceListResponse })
  async getActiveFaultTraces(): Promise<ApiSuccessResponse<ActiveFaultTraceListResponse>> {
    try {
      return success(await this.geoHazardService.getActiveFaultTraces());
    } catch (error) {
      throw translateGeoHazardError(error);
    }
  }

  @Get('datasets')
  @ApiOperation({ summary: '圖資來源與自動更新狀態' })
  @ApiOkResponse({ type: GeoHazardDatasetListResponse })
  async getDatasets(): Promise<ApiSuccessResponse<GeoHazardDatasetListResponse>> {
    return success(await this.geoHazardService.getDatasets());
  }
}
