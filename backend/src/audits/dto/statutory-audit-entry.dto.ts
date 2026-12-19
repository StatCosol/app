import {
  ArrayNotEmpty,
  ArrayUnique,
  Equals,
  IsArray,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ArrayMaxSize, IsUUID, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

export class ConfigureAuditEntryDto {
  @IsIn(['PHYSICAL', 'ONLINE']) auditMode: string;
  @IsIn(['FACTORY', 'SHOPS_ESTABLISHMENT', 'WAREHOUSE', 'CONTRACTOR'])
  unitType: string;
  @IsString() @MaxLength(200) auditeeName: string;
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsString({ each: true })
  categories: string[];
  @Equals(true) scopeAcknowledged: boolean;
}
export class ChangeAuditEntryScopeDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsString({ each: true })
  categories: string[];
  @Equals(true) scopeAcknowledged: boolean;
}
export class ReviewAuditEntryDocumentDto {
  @IsIn(['APPROVED', 'REJECTED']) status: string;
  @IsString() @MaxLength(4000) remarks: string;
  @IsInt() @Min(0) version: number;
}
export class BulkAcceptDocumentDto {
  @IsUUID() documentId: string;
  @IsInt() @Min(0) version: number;
}
/** Documents to accept together, each with the review version the screen shows. */
export class BulkAcceptDocumentsDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => BulkAcceptDocumentDto)
  documents: BulkAcceptDocumentDto[];
}
export class SaveAuditEntryDto {
  @IsString() @MaxLength(4000) answer: string;
  @IsIn(['COMPLIED', 'NON_COMPLIED', 'NOT_APPLICABLE']) status: string;
  @IsString() @MaxLength(10000) remarks: string;
  @IsInt() @Min(0) version: number;
}
export class SaveArtifactBriefDto {
  @IsString() @MaxLength(4000) artifactBrief: string;
}
/** Where the auditor's device says it is when checking in at the unit. */
export class SiteCheckinDto {
  @IsNumber() @Min(-90) @Max(90) latitude: number;
  @IsNumber() @Min(-180) @Max(180) longitude: number;
  @IsOptional() @IsNumber() @Min(0) @Max(100000) accuracyM?: number;
}
export class AiScrutinyAuditEntryDto {
  @IsOptional() @IsString() @MaxLength(4000) answer?: string;
  @IsOptional() @IsString() @MaxLength(10000) remarks?: string;
  @IsOptional() @IsString() @MaxLength(4000) artifactBrief?: string;
}
