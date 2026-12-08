import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DashboardHeroComponent } from './dashboard-hero.component';

describe('DashboardHeroComponent', () => {
  let fixture: ComponentFixture<DashboardHeroComponent>;
  let component: DashboardHeroComponent;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [DashboardHeroComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(DashboardHeroComponent);
    component = fixture.componentInstance;
  });

  it('renders title, eyebrow, clamped ring gauge, and frosted metrics', () => {
    component.eyebrow = 'Executive Command · Live';
    component.title = 'CEO Dashboard';
    component.subtitle = 'Executive compliance overview';
    component.ringValue = 115;
    component.ringLabel = '30d Compliance';
    component.metrics = [
      { label: 'Clients', value: 24, tone: 'sky' },
      { label: 'Overdue', value: 3, tone: 'red' },
    ];
    fixture.detectChanges();

    expect(component.clampedRing).toBe(100);
    expect(component.ringDisplay).toBe('100%');
    expect(component.ringStrokeColor).toBe('#34d399');
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('CEO Dashboard');
    expect(text).toContain('30d Compliance');
    expect(text).toContain('24');
  });

  it('omits ring gauge when ringValue is null', () => {
    component.title = 'Loading';
    component.ringValue = null;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.hero-ring-card')).toBeNull();
  });
});
