import { NO_ERRORS_SCHEMA, Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CommonModule } from '@angular/common';
import { provideHttpClient } from '@angular/common/http';
import { provideRouter } from '@angular/router';
import { describe, expect, it } from 'vitest';
import { AccountsLayoutComponent } from './accounts/accounts-layout/accounts-layout.component';
import { AdminLayoutComponent } from './admin/admin-layout/admin-layout.component';
import { CeoLayoutComponent } from './ceo/ceo-layout/ceo-layout.component';
import { SalesLayoutComponent } from './sales/sales-layout/sales-layout.component';

describe('Floating phone menu', () => {
  const layouts: [string, Type<unknown>][] = [
    ['Accounts', AccountsLayoutComponent],
    ['Admin', AdminLayoutComponent],
    ['CEO', CeoLayoutComponent],
    ['Sales', SalesLayoutComponent],
  ];
  it.each(layouts)('%s keeps the menu out of the corner Ask StatCo uses', (_name, type) => {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient()] });
    TestBed.overrideComponent(type, { set: { imports: [CommonModule], schemas: [NO_ERRORS_SCHEMA] } });
    const element: HTMLElement = TestBed.createComponent(type).nativeElement;
    const menu = element.querySelector('button[aria-label^="Open"]')!;
    expect(menu.classList.contains('fixed')).toBe(true);
    expect(menu.classList.contains('left-6')).toBe(true);
    expect(menu.classList.contains('right-6')).toBe(false);
  });
});
