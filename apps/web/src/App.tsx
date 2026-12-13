import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import LandingPage from './pages/LandingPage';
import { ForgotPasswordPage, LoginPage, RegisterPage } from './pages/AuthPages';
import CustomerUploadPage from './pages/CustomerUploadPage';
import OwnerDashboard from './pages/OwnerDashboard';

function ProtectedOwnerRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen bg-[#FFF5E6] flex items-center justify-center font-mono-code text-sm">
        Verifying shop session...
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/shop/:identifier" element={<CustomerUploadPage />} />
          <Route path="/s/:identifier" element={<CustomerUploadPage />} />
          <Route
            path="/dashboard"
            element={
              <ProtectedOwnerRoute>
                <OwnerDashboard />
              </ProtectedOwnerRoute>
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
