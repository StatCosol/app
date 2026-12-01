import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

/** One earlier turn of the conversation, kept on the client and sent back. */
export class AssistantHistoryTurnDto {
  @IsIn(['user', 'assistant'])
  role: 'user' | 'assistant';

  @IsString()
  @MaxLength(2000)
  content: string;
}

export class AskAssistantDto {
  @IsString()
  @MinLength(2)
  @MaxLength(500)
  question: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @ValidateNested({ each: true })
  // Without @Type the global pipe's implicit conversion turns object arrays into [[]].
  @Type(() => AssistantHistoryTurnDto)
  history?: AssistantHistoryTurnDto[];
}
