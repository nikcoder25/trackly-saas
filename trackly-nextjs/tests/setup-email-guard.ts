// Every unit test runs with the email guard on: any code path that would
// enqueue or send an email throws, so a test can never email anyone.
// The few files that test the email pipeline itself (against a mocked
// provider) turn it off for their own file only.
process.env.LIVESOV_EMAIL_GUARD = 'fail';

// Same idea for the site audit crawler: under the guard its live fetcher
// throws, so no unit test can read a real website. The crawler tests pass
// their own fetcher, which only reaches fixture servers on 127.0.0.1.
process.env.LIVESOV_CRAWL_GUARD = 'fail';
