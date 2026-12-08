import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Body,
  Query,
  ParseUUIDPipe,
  UseGuards,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { RolesGuard } from '../../auth/roles.guard';
import { Roles } from '../../auth/roles.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { InvoicesService } from '../services/invoices.service';
import {
  BillingReportQuery,
  BillingReportsService,
} from '../services/billing-reports.service';
import { ConvertProformaDto, CreateInvoiceDto, UpdateInvoiceDto } from '../dto';

@ApiTags('Accounts & Billing - Invoices')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN', 'ACCOUNTS')
@Controller({ path: 'billing/invoices', version: '1' })
export class InvoicesController {
  constructor(
    private readonly invoicesService: InvoicesService,
    private readonly billingReportsService: BillingReportsService,
  ) {}

  @ApiOperation({ summary: 'Create a new invoice' })
  @Post()
  async create(@Body() dto: CreateInvoiceDto, @CurrentUser() user: any) {
    return this.invoicesService.create(dto, user?.userId ?? user?.id);
  }

  @ApiOperation({ summary: 'List invoices with filters' })
  @Get()
  async findAll(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('status') status?: string,
    @Query('paymentStatus') paymentStatus?: string,
    @Query('overdue') overdue?: string,
    @Query('clientId') clientId?: string,
    @Query('search') search?: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
    @Query('invoiceType') invoiceType?: string,
    @Query('conversionStatus') conversionStatus?: string,
  ) {
    return this.invoicesService.findAll({
      page: page ? +page : undefined,
      limit: limit ? +limit : undefined,
      status,
      paymentStatus,
      overdue,
      clientId,
      search,
      fromDate,
      toDate,
      invoiceType,
      conversionStatus,
    });
  }

  @ApiOperation({ summary: 'Dashboard statistics' })
  @Get('stats/dashboard')
  async dashboard() {
    return this.invoicesService.getDashboardStats();
  }

  @ApiOperation({ summary: 'GST summary report' })
  @Get('reports/gst-summary')
  async gstSummary(
    @Query('fromDate') fromDate: string,
    @Query('toDate') toDate: string,
  ) {
    return this.invoicesService.getGstSummary(fromDate, toDate);
  }

  @ApiOperation({ summary: 'Advanced billing report data' })
  @Get('reports/advanced')
  async advancedReport(@Query() query: BillingReportQuery) {
    return this.billingReportsService.getReport(query);
  }

  @ApiOperation({ summary: 'Export an advanced billing report to Excel' })
  @Get('reports/advanced/export')
  async exportAdvancedReport(
    @Query() query: BillingReportQuery,
    @Res() res: Response,
  ) {
    const result = await this.billingReportsService.exportReport(query);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${result.fileName}"`,
    );
    res.send(result.buffer);
  }

  @ApiOperation({ summary: 'Get invoice by ID' })
  @Get(':id')
  async findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.invoicesService.findOne(id);
  }

  @ApiOperation({
    summary: 'Edit an invoice (only before payments are recorded)',
  })
  @Patch(':id')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateInvoiceDto,
    @CurrentUser() user: any,
  ) {
    return this.invoicesService.update(id, dto, user?.userId ?? user?.id);
  }

  @ApiOperation({ summary: 'Approve a draft invoice' })
  @Post(':id/approve')
  async approve(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: any,
  ) {
    return this.invoicesService.approve(id, user?.userId ?? user?.id);
  }

  @ApiOperation({
    summary:
      'Create (or return) a Tax Invoice from an existing Proforma Invoice',
  })
  @Post(':id/convert-to-tax-invoice')
  async convertToTaxInvoice(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConvertProformaDto,
    @CurrentUser() user: any,
  ) {
    return this.invoicesService.convertProformaToTaxInvoice(
      id,
      dto,
      user?.userId ?? user?.id,
    );
  }

  @ApiOperation({ summary: 'Cancel an invoice' })
  @Post(':id/cancel')
  async cancel(@Param('id', ParseUUIDPipe) id: string) {
    return this.invoicesService.cancel(id);
  }
}
