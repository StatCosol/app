import {
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  IsInt,
  IsIn,
  Min,
  Max,
  IsArray,
  ArrayMinSize,
  ArrayMaxSize,
  ArrayUnique,
} from 'class-validator';

export class CreatePayrollRunDto {
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  employeeIds?: string[];

  @IsUUID()
  @IsNotEmpty()
  clientId: string;

  @IsInt()
  @Min(2020)
  @Max(2099)
  periodYear: number;

  @IsInt()
  @Min(1)
  @Max(12)
  periodMonth: number;

  @IsOptional()
  @IsIn(['REGULAR', 'INTERN'])
  payrollCategory?: 'REGULAR' | 'INTERN';

  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsUUID()
  sourcePayrollInputId?: string;

  @IsOptional()
  @IsUUID()
  branchId?: string;
}
