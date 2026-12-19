import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';

/** Multipart fields sent with a contractor file to be AI-checked before upload. */
export class ContractorDocumentPrecheckDto {
  @IsUUID() branchId!: string;

  @IsString() @IsNotEmpty() @MaxLength(255) docType!: string;

  @IsOptional() @IsString() @MaxLength(255) title?: string;

  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month must be YYYY-MM' })
  month?: string;
}

/** Multipart fields sent with a branch file to be AI-checked before upload. */
export class BranchDocumentPrecheckDto {
  @IsOptional()
  @IsIn(['REGISTRATION', 'COMPLIANCE_MONTHLY', 'AUDIT_EVIDENCE'])
  category?: string;

  @IsString() @IsNotEmpty() @MaxLength(255) docType!: string;

  @IsOptional() @Matches(/^\d{4}$/) periodYear?: string;

  @IsOptional() @Matches(/^(0?[1-9]|1[0-2])$/) periodMonth?: string;
}
