/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/**/*.{js,ts,jsx,tsx,mdx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        surface: { DEFAULT: '#1a1b26', light: '#24283b', border: '#414868' },
        accent: { blue: '#7aa2f7', green: '#9ece6a', purple: '#bb9af7', orange: '#ff9e64', red: '#f7768e' },
      },
    },
  },
  plugins: [],
};
