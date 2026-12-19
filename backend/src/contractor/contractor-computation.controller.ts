import {
  Body,
  Controller,
  Get,
  Post,
  Param,
  ParseUUIDPipe,
  Query,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { makeSafeUploadOptions } from '../common/safe-upload';
import { ReqUser } from '../access/access-scope.service';
import { ContractorComputationService } from './contractor-computation.service';

const excelUploadOptions = makeSafeUploadOptions({
  memory: true,
  maxMb: 10,
  allowedMimes: [
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ],
});

@ApiTags('Contractor Computation')
@ApiBearerAuth('JWT')
@Controller({ path: 'crm/contractor-computation', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN', 'CRM', 'CEO', 'CCO')
export class CrmContractorComputationController {
  constructor(private readonly svc: ContractorComputationService) {}

  @Get('quotations/template')
  async quotationTemplate() {
    return new StreamableFile(await this.svc.quotationTemplate(), {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      disposition: 'attachment; filename="contractor-rate-card-template.xlsx"',
    });
  }

  @Get('quotations')
  listQuotations(
    @CurrentUser() user: ReqUser,
    @Query() q: Record<string, string>,
  ) {
    return this.svc.listQuotations(user, q);
  }

  @Get('mcd-computations')
  listComputations(
    @CurrentUser() user: ReqUser,
    @Query() q: Record<string, string>,
  ) {
    return this.svc.listComputations(user, q);
  }

  /** Quotations in force on a date, per head: paid, billed and the gap. */
  @Get('quotations/comparison')
  compareQuotations(
    @CurrentUser() user: ReqUser,
    @Query() q: Record<string, string>,
  ) {
    return this.svc.compareQuotations(user, q);
  }

  @Post('quotations/upload')
  @UseInterceptors(FileInterceptor('file', excelUploadOptions))
  uploadQuotations(
    @CurrentUser() user: ReqUser,
    @Body()
    dto: {
      clientId?: string;
      contractorUserId?: string;
      branchId?: string;
      effectiveFrom?: string;
    },
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.svc.uploadQuotationExcel(user, dto, file);
  }

  /** Reads a vendor's own wage breakup into draft quotations; saves nothing. */
  @Post('quotations/vendor-sheet')
  @UseInterceptors(FileInterceptor('file', excelUploadOptions))
  readVendorSheet(
    @CurrentUser() user: ReqUser,
    @Body()
    dto: {
      sheet?: string;
      clientId?: string;
      branchId?: string;
      contractorUserId?: string;
    },
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.svc.readVendorBreakup(user, file, dto?.sheet, {
      clientId: dto?.clientId,
      branchId: dto?.branchId,
      contractorUserId: dto?.contractorUserId,
    });
  }

  /** Recalculates a draft after CRM changes a line; saves nothing. */
  @Post('quotations/vendor-sheet/check')
  checkVendorSheet(@CurrentUser() user: ReqUser, @Body() body: any) {
    return this.svc.checkVendorBreakup(user, body);
  }
}

@ApiTags('Contractor Computation')
@ApiBearerAuth('JWT')
@Controller({ path: 'contractor/computation', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('CONTRACTOR')
export class ContractorComputationController {
  constructor(private readonly svc: ContractorComputationService) {}

  @Get('mcd-computations')
  listComputations(
    @CurrentUser() user: ReqUser,
    @Query() q: Record<string, string>,
  ) {
    return this.svc.listComputationsForScope(user, q);
  }

  @Post('mcd/compute')
  computeMcd(@CurrentUser() user: ReqUser, @Body() body: any) {
    return this.svc.computeMcdRows(user, body);
  }

  @Get('attendance/template')
  async attendanceTemplate() {
    return new StreamableFile(await this.svc.attendanceTemplate(), {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      disposition: 'attachment; filename="contractor-attendance-template.xlsx"',
    });
  }

  @Post('attendance/system')
  submitSystemAttendance(
    @CurrentUser() user: ReqUser,
    @Body() body: { branchId: string; periodMonth: string },
  ) {
    return this.svc.submitSystemAttendance(user, body);
  }

  @Post('attendance/upload')
  @UseInterceptors(FileInterceptor('file', excelUploadOptions))
  uploadAttendance(
    @CurrentUser() user: ReqUser,
    @Body()
    dto: {
      clientId?: string;
      contractorUserId?: string;
      branchId?: string;
      periodMonth?: string;
      uploadId?: string;
    },
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.svc.uploadAttendanceExcel(user, dto, file);
  }
}

@ApiTags('Contractor Computation')
@ApiBearerAuth('JWT')
@Controller({ path: 'client/contractor-computation', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(
  'CLIENT',
  'BRANCH',
  'BRANCH_DESK',
  'AUDITOR',
  'ADMIN',
  'CRM',
  'CEO',
  'CCO',
)
export class ClientContractorComputationController {
  constructor(private readonly svc: ContractorComputationService) {}

  @Get('mcd-computations')
  listComputations(
    @CurrentUser() user: ReqUser,
    @Query() q: Record<string, string>,
  ) {
    return this.svc.listComputationsForScope(user, q);
  }
}

@ApiTags('Contractor Attendance')
@ApiBearerAuth('JWT')
@Controller({ path: 'contractor-attendance', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('CONTRACTOR', 'CLIENT', 'BRANCH_DESK')
export class ContractorAttendanceController {
  constructor(private readonly svc: ContractorComputationService) {}

  @Get()
  list(@CurrentUser() user: ReqUser, @Query() query: Record<string, string>) {
    return this.svc.listAttendance(user, query);
  }

  /** Vendors and branches the reviewer may pull device attendance for. */
  @Get('device-sources')
  @Roles('CLIENT', 'BRANCH_DESK')
  deviceSources(@CurrentUser() user: ReqUser) {
    return this.svc.listDeviceAttendanceSources(user);
  }

  /** Branch reviewer submits a vendor's device attendance for approval. */
  @Post('device')
  @Roles('CLIENT', 'BRANCH_DESK')
  submitDevice(
    @CurrentUser() user: ReqUser,
    @Body()
    body: { branchId: string; periodMonth: string; contractorUserId: string },
  ) {
    return this.svc.submitDeviceAttendanceForContractor(user, body);
  }

  @Post(':id/review')
  @Roles('CLIENT', 'BRANCH_DESK')
  review(
    @CurrentUser() user: ReqUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body()
    body: {
      decision: string;
      remarks: string;
      rows?: Array<{
        employee_code: string;
        days_worked: number;
        ot_hours?: number;
        sunday_days_worked?: number;
        sunday_coff_days?: number;
        coff_days_availed?: number;
      }>;
    },
  ) {
    return this.svc.reviewAttendance(
      user,
      id,
      body.decision,
      body.remarks,
      body.rows,
    );
  }
}
