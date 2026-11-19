import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { of } from 'rxjs';
import { InvoiceCreateComponent } from './invoice-create.component';
import { AiService, LlmOptions } from '../../core/services/ai.service';
import { InvoiceService } from '../../core/services/invoice.service';

/** The LLM switch on the upload page (Off / Ollama / Gemini). */
const options = (over: Partial<Record<'ollama' | 'gemini', boolean>> = {}, def: LlmOptions['default'] = 'off'): LlmOptions => ({
  default: def,
  options: [
    { id: 'off', available: true, reason: null },
    { id: 'ollama', available: over.ollama ?? false, reason: over.ollama ? null : 'Ollama is not running on this server' },
    { id: 'gemini', available: over.gemini ?? true, reason: over.gemini === false ? 'No Gemini API key is set on this server' : null },
  ],
});

const setup = (opts: LlmOptions) => {
  const sent: (string | null)[] = [];
  TestBed.configureTestingModule({
    imports: [InvoiceCreateComponent],
    providers: [
      provideRouter([]), provideHttpClient(), provideHttpClientTesting(),
      { provide: AiService, useValue: { llmOptions: () => of(opts), quality: () => of(null) } },
      {
        provide: InvoiceService,
        useValue: {
          extractReceipt: (_f: File, _force: boolean, llm: string | null) => {
            sent.push(llm);
            return of({ accepted: false, quality: null, readiness: null });
          },
        },
      },
    ],
  });
  const c = TestBed.createComponent(InvoiceCreateComponent).componentInstance;
  c.loadLlmOptions();
  return { c, sent };
};

describe('LLM switch', () => {
  beforeEach(() => { try { localStorage.removeItem('invosmart.llmChoice'); } catch { /* none */ } });

  it("starts on the server's default and offers only what the server can use", () => {
    const { c } = setup(options({ gemini: true }, 'gemini'));
    expect(c.llmChoice()).toBe('gemini');
    expect(c.llmAvailable('ollama')).toBe(false);
    expect(c.llmReason('ollama')).toMatch(/not running/);
    c.setLlmChoice('ollama');                         // unavailable: ignored
    expect(c.llmChoice()).toBe('gemini');
  });

  it('remembers the last choice, but not one this server cannot use', () => {
    localStorage.setItem('invosmart.llmChoice', 'ollama');
    expect(setup(options({ gemini: true })).c.llmChoice()).toBe('off');
    TestBed.resetTestingModule();
    localStorage.setItem('invosmart.llmChoice', 'gemini');
    expect(setup(options({ gemini: true })).c.llmChoice()).toBe('gemini');
  });

  it('sends the choice with the document, and Read again uses the new one', () => {
    const { c, sent } = setup(options({ gemini: true, ollama: true }));
    const file = new File(['x'], 'r.png', { type: 'image/png' });
    c.setLlmChoice('ollama');
    c.runExtraction(file);
    c.uploadedFile.set(file);
    c.readAgainWith('gemini');
    expect(sent).toEqual(['ollama', 'gemini']);
    expect(localStorage.getItem('invosmart.llmChoice')).toBe('gemini');
  });
});
