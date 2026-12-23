// Every unit test runs with the email guard on: any code path that would
// enqueue or send an email throws, so a test can never email anyone.
// The few files that test the email pipeline itself (against a mocked
// provider) turn it off for their own file only.
process.env.LIVESOV_EMAIL_GUARD = 'fail';
