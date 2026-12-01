import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ReqUser } from '../access/access-scope.service';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { GlobalSearchQueryDto } from './dto/global-search-query.dto';
import { GlobalSearchService, SearchResponse } from './global-search.service';

/**
 * Global search for the command palette.
 *
 * Open to every signed-in role (JwtAuthGuard/RolesGuard are global); what a
 * caller can find is decided per role inside GlobalSearchService, in SQL.
 */
@ApiTags('Search')
@ApiBearerAuth('JWT')
@Controller({ path: 'search', version: '1' })
export class GlobalSearchController {
  constructor(private readonly search: GlobalSearchService) {}

  @Get()
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @ApiOperation({ summary: 'Search records the caller may open' })
  find(
    @Query() query: GlobalSearchQueryDto,
    @CurrentUser() user: ReqUser,
  ): Promise<SearchResponse> {
    return this.search.search(user, query.q, query.limit);
  }
}
