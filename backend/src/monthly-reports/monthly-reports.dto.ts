import {
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export class GenerateMonthlyReportDto {
  @IsIn(['CLIENT', 'CEO'])
  kind: 'CLIENT' | 'CEO';
  @IsOptional()
  @IsUUID()
  clientId?: string;
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  period: string;
}

export class UpdateMonthlyReportTextDto {
  @IsString() @MinLength(1) @MaxLength(1500) whatChanged: string;
  @IsString() @MinLength(1) @MaxLength(1500) atRisk: string;
  @IsString() @MinLength(1) @MaxLength(1500) nextSteps: string;
}

export class ListMonthlyReportsDto {
  @IsOptional() @IsIn(['CLIENT', 'CEO']) kind?: string;
  @IsOptional() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/) period?: string;
  @IsOptional() @IsUUID() clientId?: string;
}
