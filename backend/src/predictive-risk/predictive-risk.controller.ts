import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReqUser } from '../access/access-scope.service';
import { PredictiveRiskService } from './predictive-risk.service';
import {
  AtRiskQueryDto,
  BacktestQueryDto,
  CreatePredictiveTaskDto,
} from './dto/predictive-risk.dto';
import { RiskBand } from './predictive-risk.model';

@ApiTags('Predictive risk')
@ApiBearerAuth('JWT')
@Controller({ path: 'predictive-risk', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN', 'CCO', 'CEO', 'CRM', 'CLIENT')
export class PredictiveRiskController {
  constructor(private readonly service: PredictiveRiskService) {}

  @ApiOperation({
    summary: 'Subjects likely to miss compliance next month (scoped)',
  })
  @Get('at-risk')
  atRisk(@Query() q: AtRiskQueryDto, @CurrentUser() user: ReqUser) {
    return this.service.listAtRisk(user, {
      clientId: q.clientId,
      bands: q.bands ? (q.bands.split(',') as RiskBand[]) : undefined,
      subjectType: q.subjectType,
      limit: q.limit,
    });
  }

  @ApiOperation({
    summary: 'Create a task from a recommended action (idempotent)',
  })
  @Post('predictions/:id/tasks')
  createTask(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CreatePredictiveTaskDto,
    @CurrentUser() user: ReqUser,
  ) {
    return this.service.createTask(user, id, body.actionKey);
  }

  @ApiOperation({ summary: "Recompute today's predictions now (Admin/CEO)" })
  @Post('run-now')
  @Roles('ADMIN', 'CEO')
  runNow() {
    return this.service.runDaily();
  }

  @ApiOperation({
    summary: 'Walk-forward backtest precision/recall (Admin/CEO)',
  })
  @Get('backtest')
  @Roles('ADMIN', 'CEO')
  backtest(@Query() q: BacktestQueryDto) {
    return this.service.backtest(q.months ?? 6);
  }
}
