import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class AtRiskQueryDto {
  @IsOptional()
  @IsUUID()
  clientId?: string;

  /** Comma-separated bands, e.g. HIGH,MEDIUM (default). */
  @IsOptional()
  @Matches(/^(LOW|MEDIUM|HIGH)(,(LOW|MEDIUM|HIGH))*$/)
  bands?: string;

  @IsOptional()
  @IsIn(['BRANCH', 'CONTRACTOR'])
  subjectType?: 'BRANCH' | 'CONTRACTOR';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class CreatePredictiveTaskDto {
  @IsString()
  @MaxLength(400)
  actionKey!: string;
}

export class BacktestQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(24)
  months?: number;
}
