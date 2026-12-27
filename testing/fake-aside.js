// 시험용 가짜 어사이드. 받은 인자를 FAKE_LOG에 남기고 FAKE_MODE대로 답한다.
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_LOG, JSON.stringify(args) + '\n');
const reply = (o) => console.log(JSON.stringify({ session: { id: 'ses_1' }, outcome: 'completed', answer: null, error: null, ...o }));
if (args[0] === 'exec') {
  const mode = process.env.FAKE_MODE;
  if (mode === 'slow') await new Promise((r) => setTimeout(r, 900));
  if (mode === 'timed_out') { reply({ outcome: 'timed_out' }); process.exitCode = 1; }
  else if (mode === 'failed') { reply({ outcome: 'failed', error: 'credits used up' }); process.exitCode = 1; }
  else if (mode === 'not_running') { console.error('cannot connect'); process.exitCode = 1; }
  else if (!args.at(-1).startsWith('네이버 블로그')) reply({ answer: mode === 'headings' ? '제목\n\n## 하는 일\n본문' : '어사이드의 답' });
  else if (mode === 'no_login') reply({ answer: '확인했어요.\n결과: 실패 네이버 로그인이 필요해요.' });
  else if (mode === 'unclear') reply({ answer: '잘 모르겠어요.' });
  else reply({ answer: '저장했어요.\n**결과: 완료 https://blog.naver.com/someone/123**' });
}
