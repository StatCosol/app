import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsUUID,
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class AcknowledgePrecheckFindingDto {
  @IsString()
  @MinLength(10)
  @MaxLength(1000)
  reason: string;
}

export class BulkAcknowledgePrecheckDto extends AcknowledgePrecheckFindingDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  findingIds: string[];
}

export class UpdatePrecheckSettingsDto {
  @IsOptional() @IsNumber() @Min(1) @Max(500) momEmployeePct?: number;
  @IsOptional() @IsNumber() @Min(1) @Max(500) momTotalPct?: number;
  @IsOptional() @IsNumber() @Min(1000) @Max(1000000) pfWageCeiling?: number;
  @IsOptional() @IsNumber() @Min(1000) @Max(1000000) esiWageCeiling?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(10000) esiExemptDailyWage?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(1000) amountTolerance?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(5) daysTolerance?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(24) otHoursTolerance?: number;
  @IsOptional() @IsIn(['GROSS', 'BASIC_DA']) minWageBasis?:
    | 'GROSS'
    | 'BASIC_DA';
  @IsOptional()
  @IsIn(['HIGH', 'MEDIUM', 'LOW'])
  missingBankSeverity?: 'HIGH' | 'MEDIUM' | 'LOW';
  @IsOptional() @IsBoolean() aiEnabled?: boolean;
}
