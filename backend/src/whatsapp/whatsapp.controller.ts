import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Logger,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiExcludeEndpoint,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { Public } from '../auth/public.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReqUser } from '../access/access-scope.service';
import { WhatsAppAdminService } from './whatsapp-admin.service';
import { WhatsAppNotifierService } from './whatsapp-notifier.service';
import { WhatsAppService } from './whatsapp.service';
import { verifyMetaSignature } from './whatsapp-signature';
import {
  SetWhatsAppClientDto,
  SetWhatsAppPreferenceDto,
  WhatsAppClientQueryDto,
  WhatsAppDeliveryQueryDto,
} from './dto/whatsapp.dto';

@ApiTags('Admin')
@ApiBearerAuth('JWT')
@Controller({ path: 'admin/whatsapp', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
export class WhatsAppAdminController {
  constructor(private readonly svc: WhatsAppAdminService) {}

  @ApiOperation({ summary: 'WhatsApp channel status and template mapping' })
  @Get('status')
  status() {
    return this.svc.status();
  }

  @ApiOperation({ summary: 'Per-client WhatsApp enablement' })
  @Get('clients')
  clients(@Query() q: WhatsAppClientQueryDto) {
    return this.svc.listClients(q.search);
  }

  @ApiOperation({ summary: 'Turn WhatsApp alerts on/off for one client' })
  @Put('clients/:clientId')
  setClient(
    @CurrentUser() user: ReqUser,
    @Param('clientId', ParseUUIDPipe) clientId: string,
    @Body() dto: SetWhatsAppClientDto,
  ) {
    return this.svc.setClientEnabled(
      clientId,
      dto.enabled,
      user.userId ?? user.id,
    );
  }

  @ApiOperation({ summary: 'WhatsApp delivery log' })
  @Get('deliveries')
  deliveries(@Query() q: WhatsAppDeliveryQueryDto) {
    return this.svc.deliveries(q);
  }

  @ApiOperation({ summary: "Send the test template to the admin's own mobile" })
  @Post('test')
  @HttpCode(200)
  test(@CurrentUser() user: ReqUser) {
    return this.svc.sendTest(user.userId ?? user.id);
  }
}

/** Every signed-in user manages their own WhatsApp consent. */
@ApiTags('Notifications')
@ApiBearerAuth('JWT')
@Controller({ path: 'me/whatsapp', version: '1' })
@UseGuards(JwtAuthGuard)
export class WhatsAppPreferenceController {
  constructor(private readonly notifier: WhatsAppNotifierService) {}

  @Get()
  get(@CurrentUser() user: ReqUser) {
    return this.notifier.getPreference(user.userId ?? user.id);
  }

  @Put()
  set(@CurrentUser() user: ReqUser, @Body() dto: SetWhatsAppPreferenceDto) {
    return this.notifier.setPreference(
      user.userId ?? user.id,
      dto.optedIn,
      'APP',
    );
  }
}

/**
 * Meta webhook: delivery statuses and inbound replies (STOP/START).
 * Public by necessity; authenticity comes from the X-Hub-Signature-256 HMAC
 * over the raw body (captured in main.ts for this path only).
 */
@Controller({ path: 'whatsapp/webhook', version: '1' })
@Public()
export class WhatsAppWebhookController {
  private readonly log = new Logger(WhatsAppWebhookController.name);

  constructor(
    private readonly channel: WhatsAppService,
    private readonly notifier: WhatsAppNotifierService,
  ) {}

  /** Subscription handshake Meta performs when the callback URL is saved. */
  @ApiExcludeEndpoint()
  @Get()
  verify(
    @Query('hub.mode') mode: string,
    @Query('hub.verify_token') token: string,
    @Query('hub.challenge') challenge: string,
  ): string {
    const expected = this.channel.config.verifyToken;
    if (!expected || mode !== 'subscribe' || token !== expected)
      throw new ForbiddenException('Verification failed');
    return String(challenge ?? '')
      .replace(/[^\w.-]/g, '')
      .slice(0, 200);
  }

  @ApiExcludeEndpoint()
  @Post()
  @HttpCode(200)
  async receive(
    @Req() req: { rawBody?: Buffer; body?: unknown },
    @Headers('x-hub-signature-256') signature: string | undefined,
  ) {
    if (
      !verifyMetaSignature(
        req.rawBody,
        signature,
        this.channel.config.appSecret,
      )
    ) {
      this.log.warn('WhatsApp webhook rejected: bad or missing signature');
      throw new ForbiddenException('Invalid signature');
    }
    const result = await this.notifier.handleWebhook(req.body);
    return { ok: true, ...result };
  }
}
