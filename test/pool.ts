/** 把互不相干的对局分给几个线程同时跑：一局要一两秒，几百局挨个来得等上一刻钟。 */
import { availableParallelism } from 'node:os';
import { Worker, parentPort } from 'node:worker_threads';

/**
 * 主线程这一头。每个线程把 file 从头执行一遍，由它调用 serve() 接活。
 * 结果按 jobs 的次序交回；done 在每做完一件时报一声做完了几件。
 */
export async function spread<Job, Result>(file: string, jobs: readonly Job[], done?: (count: number) => void): Promise<Result[]> {
  const out: Result[] = [];
  let [next, count] = [0, 0];
  // 留两个核给别的程序
  const threads = Math.min(jobs.length, Math.max(1, availableParallelism() - 2));
  await Promise.all(Array.from({ length: threads }, () => new Promise<void>((resolve, reject) => {
    const worker = new Worker(file);
    let at = -1;
    const give = (): void => {
      if (next < jobs.length) worker.postMessage(jobs[(at = next++)]);
      else void worker.terminate().then(() => resolve());
    };
    worker.on('message', (result: Result) => {
      out[at] = result;
      done?.(++count);
      give();
    });
    worker.on('error', (cause) => reject(new Error(`Failed on ${JSON.stringify(jobs[at])}`, { cause })));
    give();
  })));
  return out;
}

/** 命令行里写的是不是不小于 least 的整数。局数、种子写成 1.5、-5 也跑得起来，结果却没有意义 */
export const whole = (x: string, least = 0): boolean => /^\d+$/.test(x) && +x >= least;

/** 线程那一头：来一件做一件 */
export const serve = <Job, Result>(work: (job: Job) => Result): void => {
  parentPort!.on('message', (job: Job) => parentPort!.postMessage(work(job)));
};
