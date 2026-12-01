import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module';
import { AiModule } from '../ai/ai.module';
import { AssistantController } from './assistant.controller';
import { AssistantScopeService } from './assistant-scope.service';
import { AssistantToolsService } from './assistant-tools.service';
import { AssistantService } from './assistant.service';

@Module({
  imports: [AccessModule, AiModule],
  controllers: [AssistantController],
  providers: [AssistantService, AssistantScopeService, AssistantToolsService],
})
export class AssistantModule {}
