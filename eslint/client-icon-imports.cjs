// Lucide icons must be imported one module each: the barrel import tripled the web bundle in
// the feature 002 spike (research §1). Shared by eslint.config.js and its unit test.
module.exports = {
  'no-restricted-imports': [
    'error',
    {
      paths: [
        {
          name: 'lucide-react-native',
          message: 'Import icons one module each: lucide-react-native/icons/<name>',
        },
      ],
    },
  ],
};
