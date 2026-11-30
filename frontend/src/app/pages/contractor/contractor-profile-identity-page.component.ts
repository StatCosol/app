import { Component, ChangeDetectionStrategy } from '@angular/core';
import { ContractorProfileComponent } from './contractor-profile.component';

@Component({
  standalone: true,
  selector: 'app-contractor-profile-identity-page',
  imports: [ContractorProfileComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `<app-contractor-profile></app-contractor-profile>`,
})
export class ContractorProfileIdentityPageComponent {}
