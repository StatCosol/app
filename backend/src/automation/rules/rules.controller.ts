import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { RolesGuard } from '../../auth/roles.guard';
import { Roles } from '../../auth/roles.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { ReqUser } from '../../access/access-scope.service';
import { RulesService } from './rules.service';
import {
  RuleEnabledDto,
  RuleListQueryDto,
  RuleOptionsQueryDto,
  RuleRunDto,
  SaveRuleDto,
} from './rule.dto';

/**
 * One controller for all three portals. Scope is enforced in RulesService
 * (ADMIN: all; CRM: assigned companies; CLIENT: own company, own users).
 */
@ApiTags('Automation Rules')
@ApiBearerAuth('JWT')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN', 'CRM', 'CLIENT')
@Controller({ path: 'automation/rules', version: '1' })
export class RulesController {
  constructor(private readonly rules: RulesService) {}

  @Get('options')
  async options(@CurrentUser() user: ReqUser, @Query() q: RuleOptionsQueryDto) {
    return this.rules.options(
      await this.rules.actor(user),
      q.clientId?.toLowerCase(),
    );
  }

  @Get()
  async list(@CurrentUser() user: ReqUser, @Query() q: RuleListQueryDto) {
    return this.rules.list(await this.rules.actor(user), q.clientId);
  }

  @Post('preview')
  async preview(@CurrentUser() user: ReqUser, @Body() dto: SaveRuleDto) {
    return this.rules.preview(await this.rules.actor(user), dto);
  }

  @Post()
  async create(@CurrentUser() user: ReqUser, @Body() dto: SaveRuleDto) {
    return this.rules.create(await this.rules.actor(user), dto);
  }

  @Get(':id')
  async get(
    @CurrentUser() user: ReqUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.rules.get(await this.rules.actor(user), id);
  }

  @Put(':id')
  async update(
    @CurrentUser() user: ReqUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveRuleDto,
  ) {
    return this.rules.update(await this.rules.actor(user), id, dto);
  }

  @Post(':id/enabled')
  async enabled(
    @CurrentUser() user: ReqUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RuleEnabledDto,
  ) {
    return this.rules.setEnabled(
      await this.rules.actor(user),
      id,
      dto.enabled,
      dto.version,
    );
  }

  @Delete(':id')
  async remove(
    @CurrentUser() user: ReqUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.rules.remove(await this.rules.actor(user), id);
  }

  @Post(':id/dry-run')
  async dryRun(
    @CurrentUser() user: ReqUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.rules.dryRun(await this.rules.actor(user), id);
  }

  @Post(':id/run')
  async run(
    @CurrentUser() user: ReqUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RuleRunDto,
  ) {
    return this.rules.run(await this.rules.actor(user), id, dto.requestId);
  }

  @Get(':id/runs')
  async runs(
    @CurrentUser() user: ReqUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.rules.runs(await this.rules.actor(user), id);
  }
}
