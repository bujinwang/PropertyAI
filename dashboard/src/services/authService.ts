interface LoginResponse {
  data: {
    user: {
      id: string;
      name: string;
      email: string;
      role: string;
    };
    token: string;
    refreshToken: string;
  };
}

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001/api';

interface UserProperty {
  id: string;
  name?: string;
}

class AuthService {
  /**
   * Properties the given user is allowed to access. Used by the dashboard's
   * RBAC filtering; an empty list means "no property restriction resolved",
   * which lets callers fall back to their unfiltered request.
   */
  async getUserProperties(userId: string): Promise<UserProperty[]> {
    const response = await fetch(`${API_URL}/users/${userId}/properties`, {
      headers: {
        'Content-Type': 'application/json',
        ...(localStorage.getItem('authToken')
          ? { Authorization: `Bearer ${localStorage.getItem('authToken')}` }
          : {}),
      },
    });

    if (!response.ok) {
      return [];
    }

    const payload = await response.json();
    return Array.isArray(payload) ? payload : payload?.data ?? [];
  }

  async login(email: string, password: string): Promise<LoginResponse> {
    const response = await fetch(`${import.meta.env.VITE_API_URL || 'http://localhost:3001/api'}/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email, password }),
    });

    if (!response.ok) {
      const errorData = await response.json();
      throw new Error(errorData.message || 'API endpoint not found');
    }

    return response.json();
  }

  async oauthLogin(provider: 'google' | 'facebook', token: string) {
    const response = await fetch(`${import.meta.env.VITE_API_URL || 'http://localhost:3001/api'}/auth/${provider}/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ token }),
    });
    return response.json();
  }
}

export default new AuthService();
