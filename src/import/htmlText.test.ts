import { describe, expect, it } from 'vitest';
import { htmlToText } from './htmlText';

describe('htmlToText', () => {
  it('keeps line breaks and paragraph structure', () => {
    const { text, formattingLost } = htmlToText('<p>One</p><p>Two<br>three</p><div>Four</div>');
    expect(text).toBe('One\nTwo\nthree\nFour');
    expect(formattingLost).toBe(false);
  });

  it('never executes or keeps scripts and styles', () => {
    const { text } = htmlToText('<style>p{}</style><script>window.hacked=1</script><p>safe</p>');
    expect(text).toBe('safe');
    expect((window as unknown as { hacked?: number }).hacked).toBeUndefined();
  });

  it('keeps link targets that are not already visible and ignores unsafe ones', () => {
    const { text } = htmlToText(
      '<a href="https://a.example/x">site</a> <a href="https://b.example">https://b.example</a> <a href="javascript:alert(1)">bad</a> <a>none</a>',
    );
    expect(text).toBe('site (https://a.example/x) https://b.example bad none');
  });

  it('turns lists into bullets and reports lost formatting', () => {
    const { text, formattingLost } = htmlToText('<ul><li>a</li><li><b>b</b></li></ul>');
    expect(text).toBe('- a\n- b');
    expect(formattingLost).toBe(true);
  });

  it('collapses whitespace and blank lines', () => {
    const { text } = htmlToText('<p>  a \n  b  </p><br><br><br><br><p>c</p>');
    expect(text).toBe('a b\n\nc');
  });

  it('handles empty and comment-only input', () => {
    expect(htmlToText('').text).toBe('');
    expect(htmlToText('<!-- note -->').text).toBe('');
  });
});
